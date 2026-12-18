//! Message tests: storage, deduplication, TTL, claim races, permissions,
//! redaction and the send budget, all on an in-memory ledger.
use super::*;
use crate::database;
use rusqlite::Connection;

fn ledger_db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    database::schema(&db).unwrap();
    db
}

fn session(agent: &str, session: &str) -> Participant {
    Participant {
        agent: agent.into(),
        session: Some(session.into()),
        turn: None,
    }
}

fn context<'a>(
    db: &'a Connection,
    agents: &'a [String],
    channels: &'a HashMap<String, Vec<String>>,
    now: i64,
) -> Ledger<'a> {
    Ledger {
        db,
        agents,
        channels,
        broadcast: true,
        paused: false,
        now,
    }
}

fn send(
    hub: &Hub,
    ledger: &Ledger<'_>,
    from: &Participant,
    to: &str,
    kind: &str,
    text: &str,
) -> Value {
    hub.send(ledger, from, &json!({"to":to,"kind":kind,"text":text}))
        .unwrap()
}

fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |row| row.get(0)).unwrap()
}

/// Records the ledger session a handoff may cite.
fn known_session(db: &Connection, agent: &str, id: &str) {
    db.execute(
        "INSERT INTO session_mapping(source,session_id,canonical_path,parent_id,updated_at_ms)
         VALUES(?1,?2,?3,NULL,0)",
        rusqlite::params![agent, id, format!("/logs/{agent}/{id}.jsonl")],
    )
    .unwrap();
}

#[test]
fn a_message_is_kept_once_and_its_recipient_reads_it_once() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 1_000_000;
    let agents = vec!["codex".to_string()];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    store::set_permission(&db, "claude", "codex", "allow", now).unwrap();
    let from = session("claude", "s1");
    let sent = send(
        &hub,
        &ledger,
        &from,
        "session:codex/c1",
        "note",
        "I changed snapshot.rs",
    );
    assert_eq!(sent["state"], HELD, "a first contact waits for the person");
    let id = sent["id"].as_str().unwrap();
    hub.action(
        &ledger,
        &json!({"action":"approve","messageId":id,"always":true}),
    )
    .unwrap();

    let viewer = session("codex", "c1");
    let first = hub.inbox(&ledger, &viewer, &json!({})).unwrap();
    assert_eq!(first["items"].as_array().unwrap().len(), 1, "{first}");
    assert_eq!(first["items"][0]["from"]["agent"], "claude");
    assert_eq!(first["items"][0]["from"]["verified"], true);
    assert_eq!(first["items"][0]["text"], "I changed snapshot.rs");
    let again = hub.inbox(&ledger, &viewer, &json!({})).unwrap();
    assert_eq!(
        again["items"].as_array().unwrap().len(),
        0,
        "read means once"
    );
    assert_eq!(count(&db, "SELECT count(*) FROM agent_message"), 1);
    assert_eq!(
        count(&db, "SELECT count(*) FROM agent_message_recipient"),
        1
    );
    // The other session never sees a session-directed message.
    let other = session("codex", "c2");
    let stranger = hub.inbox(&ledger, &other, &json!({})).unwrap();
    assert_eq!(stranger["items"].as_array().unwrap().len(), 0);
}

#[test]
fn a_duplicate_send_returns_the_first_message_and_writes_nothing() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 2_000_000;
    let agents = vec!["codex".to_string()];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");
    let explicit =
        json!({"to":"agent:codex","kind":"note","text":"freeze main","dedupeKey":"freeze"});
    let first = hub.send(&ledger, &from, &explicit).unwrap();
    let second = hub.send(&ledger, &from, &explicit).unwrap();
    assert_eq!(first["id"], second["id"]);
    assert_eq!(second["duplicate"], true);
    assert_eq!(count(&db, "SELECT count(*) FROM agent_message"), 1);

    // Without a key, the same text in the same minute is the same message.
    let stable = json!({"to":"agent:codex","kind":"note","text":"build is green"});
    let one = hub.send(&ledger, &from, &stable).unwrap();
    let two = hub.send(&ledger, &from, &stable).unwrap();
    assert_eq!(one["id"], two["id"]);
    assert_eq!(two["duplicate"], true);
    assert_eq!(count(&db, "SELECT count(*) FROM agent_message"), 2);
    // Another minute is another message; sendAgain skips the check.
    let later = context(&db, &agents, &channels, now + DEDUPE_BUCKET_MS + 1);
    let three = hub.send(&later, &from, &stable).unwrap();
    assert_eq!(three["duplicate"], false);
    let mut again = stable.clone();
    again["sendAgain"] = json!(true);
    let four = hub.send(&later, &from, &again).unwrap();
    assert_eq!(four["duplicate"], false);
    assert_eq!(count(&db, "SELECT count(*) FROM agent_message"), 4);
}

#[test]
fn an_expired_message_leaves_the_inbox_and_keeps_an_audit_row() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 3_000_000;
    let agents: Vec<String> = vec![];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");
    let sent = hub
        .send(
            &ledger,
            &from,
            &json!({"to":"user","kind":"note","text":"for the person","ttlSeconds":60}),
        )
        .unwrap();
    let id = sent["id"].as_str().unwrap().to_owned();
    assert_eq!(sent["state"], DELIVERED);

    let later = context(&db, &agents, &channels, now + 60_001);
    assert!(hub.sweep(&db, later.now));
    let state: String = db
        .query_row(
            "SELECT state FROM agent_message WHERE id=?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, EXPIRED);
    let page = hub.page(&later, &json!({})).unwrap();
    assert_eq!(page["items"][0]["state"], EXPIRED);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM agent_message_audit WHERE action='expire'"
        ),
        1
    );
    // Due at the expiry, not on a poll.
    assert!(hub.next_deadline(Some(&db)).is_none());
}

#[test]
fn only_one_session_wins_a_claim_and_a_lapsed_claim_returns() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 4_000_000;
    let agents = vec!["codex".to_string()];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    store::set_permission(&db, "claude", "codex", "allow", now).unwrap();
    let from = session("claude", "s1");
    let first = send(
        &hub,
        &ledger,
        &from,
        "agent:codex",
        "request",
        "which contract?",
    );
    hub.action(
        &ledger,
        &json!({"action":"approve","messageId":first["id"],"always":true}),
    )
    .unwrap();
    let second = send(&hub, &ledger, &from, "agent:codex", "request", "see above");
    assert_eq!(second["state"], DELIVERED);
    let id = second["id"].as_str().unwrap().to_owned();

    let a = session("codex", "a");
    let b = session("codex", "b");
    let claimed = hub.claim(&ledger, &a, &json!({"id":id})).unwrap();
    assert_eq!(claimed["state"], CLAIMED);
    assert!(claimed["body"]["text"].is_string());
    let lost = hub.claim(&ledger, &b, &json!({"id":id})).unwrap();
    assert_eq!(lost["alreadyClaimedBy"], "codex:a");
    assert!(lost["body"].is_null());

    // Ten minutes without a completion returns it to the inbox.
    let later = context(&db, &agents, &channels, now + CLAIM_MS + 1);
    assert!(hub.sweep(&db, later.now));
    assert_eq!(
        hub.claim(&later, &b, &json!({"id":id})).unwrap()["state"],
        CLAIMED
    );
}

#[test]
fn a_denied_pair_writes_nothing_and_an_ask_pair_waits_for_the_person() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 5_000_000;
    let agents = vec!["codex".to_string()];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");

    store::set_permission(&db, "claude", "codex", "deny", now).unwrap();
    let refused = send(&hub, &ledger, &from, "agent:codex", "note", "hello");
    assert_eq!(refused["refused"], true);
    assert_eq!(refused["reason"], "denied");
    assert_eq!(count(&db, "SELECT count(*) FROM agent_message"), 0);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM agent_message_audit WHERE action='deny'"
        ),
        1
    );

    store::remove_permission(&db, "claude", "codex").unwrap();
    let held = send(&hub, &ledger, &from, "agent:codex", "note", "hello again");
    assert_eq!(held["state"], HELD, "the default policy is ask");
    let id = held["id"].as_str().unwrap();
    hub.action(
        &ledger,
        &json!({"action":"approve","messageId":id,"always":true}),
    )
    .unwrap();
    let state: String = db
        .query_row("SELECT state FROM agent_message WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(state, DELIVERED);
    assert_eq!(store::permission(&db, "claude", "codex").unwrap(), "allow");
}

#[test]
fn secrets_are_redacted_before_the_body_is_stored() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 6_000_000;
    let agents: Vec<String> = vec![];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");
    let text = "use sk-abc123SECRET\nSECRET_KEY=hunter2\nplus aB3dE5gH7jK9lM2nP4qR6sT8vW0xY";
    let sent = hub
        .send(
            &ledger,
            &from,
            &json!({"to":"user","kind":"note","text":text}),
        )
        .unwrap();
    let id = sent["id"].as_str().unwrap();
    let stored: String = db
        .query_row("SELECT body FROM agent_message WHERE id=?1", [id], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(!stored.contains("sk-abc123SECRET"), "{stored}");
    assert!(!stored.contains("hunter2"), "{stored}");
    assert!(
        !stored.contains("aB3dE5gH7jK9lM2nP4qR6sT8vW0xY"),
        "{stored}"
    );
    assert!(stored.contains("[redacted:token]"), "{stored}");
    assert!(stored.contains("[redacted:env]"), "{stored}");
    assert!(stored.contains("[redacted:entropy]"), "{stored}");
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM agent_message WHERE body LIKE '%sk-%'"
        ),
        0
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM agent_message_audit WHERE action='redact'"
        ),
        1
    );
    // The audit carries counts, never the body.
    let detail: String = db
        .query_row(
            "SELECT detail FROM agent_message_audit WHERE action='redact'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(!detail.contains("hunter2"));
}

#[test]
fn the_thirty_first_send_in_five_minutes_is_refused() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 7_000_000;
    let agents: Vec<String> = vec![];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");
    for index in 0..SESSION_SENDS {
        let sent = send(
            &hub,
            &ledger,
            &from,
            "user",
            "note",
            &format!("message {index}"),
        );
        assert_ne!(sent["refused"], true, "{sent}");
    }
    let refused = send(&hub, &ledger, &from, "user", "note", "one too many");
    assert_eq!(refused["refused"], true);
    assert_eq!(refused["reason"], "rate");
    assert!(refused["retryAfterSeconds"].as_i64().unwrap() > 0);
    assert_eq!(count(&db, "SELECT count(*) FROM agent_message"), 30);
    // Another session has its own budget.
    let other = session("codex", "c1");
    assert_ne!(
        send(&hub, &ledger, &other, "user", "note", "still fine")["refused"],
        true
    );
}

#[test]
fn a_handoff_must_cite_a_session_the_ledger_can_read() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 8_000_000;
    let agents = vec!["codex".to_string()];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");
    let unknown = json!({
        "to":"agent:codex","kind":"handoff","text":"carry on",
        "artifacts":[{"kind":"session","value":"claude/missing"}],
    });
    let error = hub.send(&ledger, &from, &unknown).unwrap_err();
    assert!(error.contains("cannot be read"), "{error}");
    let missing = json!({"to":"agent:codex","kind":"handoff","text":"carry on"});
    assert!(hub.send(&ledger, &from, &missing).is_err());

    known_session(&db, "claude", "s1");
    let readable = json!({
        "to":"agent:codex","kind":"handoff","text":"carry on",
        "artifacts":[{"kind":"session","value":"claude/s1"}],
        "constraints":["do not touch usage"],
    });
    let sent = hub.send(&ledger, &from, &readable).unwrap();
    assert_eq!(sent["state"], HELD);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM agent_message WHERE kind='handoff'"
        ),
        1
    );
}

#[test]
fn the_caller_is_the_only_identity_and_from_arguments_are_refused() {
    let named = json!({"caller":{"client":"codex","sessionId":"t1","turnId":"u1"}});
    let who = Participant::caller(&named).unwrap();
    assert_eq!(who.agent, "codex");
    assert_eq!(who.session.as_deref(), Some("t1"));
    assert_eq!(who.turn.as_deref(), Some("u1"));

    let anonymous =
        Participant::caller(&json!({"caller":{"client":"cursor","sessionId":null}})).unwrap();
    assert_eq!(anonymous.session, None);
    assert_eq!(anonymous.agent, "cursor");

    for params in [
        json!({"caller":{"client":"codex"},"fromSession":"someone-else"}),
        json!({"caller":{"client":"codex"},"fromAgent":"claude"}),
        json!({"caller":{"client":"codex"},"from":"claude"}),
        json!({}),
        json!({"caller":{"client":"bad name!"}}),
    ] {
        assert!(
            Participant::caller(&params).is_err(),
            "should refuse {params}"
        );
    }
}

#[test]
fn user_messages_reach_the_person_and_no_agent() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 9_000_000;
    let agents = vec!["claude".to_string(), "codex".to_string()];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");
    let sent = send(&hub, &ledger, &from, "user", "note", "please look at this");
    assert_eq!(sent["state"], DELIVERED);
    let inbox = hub.inbox(&ledger, &from, &json!({})).unwrap();
    assert_eq!(
        inbox["items"].as_array().unwrap().len(),
        0,
        "never injected"
    );
    // Not even by id: a person's message is not an agent's to take.
    assert!(hub
        .claim(&ledger, &from, &json!({"id":sent["id"]}))
        .is_err());
    assert!(hub
        .ack(&ledger, &from, &json!({"id":sent["id"],"state":"done"}))
        .is_err());
    let page = hub.page(&ledger, &json!({})).unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    let section = hub.snapshot(&db, false);
    assert_eq!(section["unread"], 1);
    assert_eq!(section["held"], 0);
}

#[test]
fn a_broadcast_is_off_by_default_and_held_when_it_is_on() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 10_000_000;
    let agents = vec![
        "claude".to_string(),
        "codex".to_string(),
        "cursor".to_string(),
        "deepseek".to_string(),
    ];
    let channels = HashMap::new();
    let from = session("claude", "s1");

    let mut off = context(&db, &agents, &channels, now);
    off.broadcast = false;
    let refused = send(
        &hub,
        &off,
        &from,
        "broadcast",
        "note",
        "freeze main tonight",
    );
    assert_eq!(refused["refused"], true);
    assert_eq!(refused["reason"], "broadcast_off");
    assert_eq!(count(&db, "SELECT count(*) FROM agent_message"), 0);

    let on = context(&db, &agents, &channels, now);
    let sent = send(&hub, &on, &from, "broadcast", "note", "freeze main tonight");
    assert_eq!(sent["state"], HELD, "every broadcast waits for the person");
    assert_eq!(sent["deliveredTo"].as_array().unwrap().len(), 3);
    assert_eq!(
        count(&db, "SELECT count(*) FROM agent_message_recipient"),
        3,
        "one body, one row per agent"
    );
}

#[test]
fn a_channel_reaches_its_subscribers_and_a_paused_ledger_holds_everything() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 11_000_000;
    let agents = vec!["claude".to_string()];
    let mut channels = HashMap::new();
    channels.insert(
        "repo-agent-hud".to_string(),
        vec!["codex".to_string(), "cursor".to_string()],
    );
    let ledger = context(&db, &agents, &channels, now);
    store::set_permission(&db, "claude", "codex", "allow", now).unwrap();
    let from = session("claude", "s1");
    let sent = send(
        &hub,
        &ledger,
        &from,
        "channel:repo-agent-hud",
        "note",
        "frozen",
    );
    assert_eq!(sent["state"], HELD);
    assert_eq!(sent["deliveredTo"].as_array().unwrap().len(), 2);
    let listed = hub.channels(&ledger).unwrap();
    assert_eq!(listed["channels"][0]["name"], "repo-agent-hud");
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM agent_message_recipient WHERE to_kind='channel'"
        ),
        2
    );

    hub.action(
        &ledger,
        &json!({"action":"approve","messageId":sent["id"],"always":true}),
    )
    .unwrap();
    let mut paused = context(&db, &agents, &channels, now);
    paused.paused = true;
    let held = send(&hub, &paused, &from, "agent:codex", "note", "while paused");
    assert_eq!(held["state"], HELD);
}

#[test]
fn the_snapshot_section_is_bounded() {
    let db = ledger_db();
    let hub = Hub::default();
    let now = 12_000_000;
    let agents: Vec<String> = vec![];
    let channels = HashMap::new();
    let ledger = context(&db, &agents, &channels, now);
    let from = session("claude", "s1");
    for index in 0..8 {
        let text = format!("{index}: {}", "x".repeat(300));
        send(&hub, &ledger, &from, "user", "note", &text);
    }
    let section = hub.snapshot(&db, true);
    assert_eq!(section["latest"].as_array().unwrap().len(), 5);
    assert_eq!(section["paused"], true);
    assert_eq!(section["unread"], 8);
    assert!(
        section["latest"][0]["text"]
            .as_str()
            .unwrap()
            .chars()
            .count()
            <= 200
    );
    assert_eq!(section["revision"], hub.revision());
}

#[test]
fn the_aggregate_state_follows_its_recipients() {
    let states = |list: &[&str]| {
        list.iter()
            .map(|state| state.to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(aggregate(&states(&["delivered", "delivered"])), DELIVERED);
    assert_eq!(aggregate(&states(&["held", "delivered"])), HELD);
    assert_eq!(aggregate(&states(&["rejected", "rejected"])), REJECTED);
    assert_eq!(aggregate(&states(&["replied", "completed"])), REPLIED);
    assert_eq!(aggregate(&states(&["expired", "rejected"])), EXPIRED);
    assert_eq!(aggregate(&states(&["read", "completed"])), READ);
}
