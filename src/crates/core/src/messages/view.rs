//! Read models over the message tables: one participant's inbox, a thread,
//! the person's page, and the bounded section the snapshot carries.
use super::{store, DELIVERED};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

/// Who is reading: the calling session, as the relay named it.
pub(super) struct Viewer<'a> {
    pub agent: &'a str,
    pub session: Option<&'a str>,
}

pub(super) struct InboxQuery<'a> {
    pub thread: Option<&'a str>,
    pub limit: usize,
    pub cursor: Option<&'a str>,
    pub include_body: bool,
    pub unread_only: bool,
}

/// The visible predicate shared by the inbox and its unread count: a session's
/// own rows, and the queues it may take from. A caller with no session never
/// sees a row that belongs to someone else's session.
const VISIBLE: &str =
    "r.to_kind<>'user' AND r.to_agent=?1 AND (r.to_session IS NULL OR r.to_session=?2)";

pub(super) fn inbox(
    db: &Connection,
    viewer: &Viewer,
    query: &InboxQuery,
    now: i64,
) -> Result<(Vec<Value>, Option<String>, i64, i64), String> {
    let session = viewer.session.unwrap_or("");
    let unread: i64 = db
        .query_row(
            &format!("SELECT count(*) FROM agent_message_recipient r WHERE {VISIBLE} AND r.state='delivered'"),
            params![viewer.agent, session],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    // A message waiting for the person is not the recipient's to read: it is
    // counted here so the tool can say so, and its words stay out of the items.
    let held: i64 = db
        .query_row(
            &format!(
                "SELECT count(*) FROM agent_message_recipient r WHERE {VISIBLE} AND r.state='held'"
            ),
            params![viewer.agent, session],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let (cursor_at, cursor_id) = query
        .cursor
        .and_then(parse_cursor)
        .map(|(at, id)| (Some(at), Some(id)))
        .unwrap_or((None, None));
    let mut statement = db
        .prepare(&format!(
            "SELECT m.id,m.thread_id,m.reply_to,m.kind,m.from_agent,m.from_session,m.from_turn,
                m.body,m.created_at_ms,m.expires_at_ms,m.reply_by_ms,
                r.to_kind,r.to_value,r.to_agent,r.to_session,r.state
             FROM agent_message m JOIN agent_message_recipient r ON r.message_id=m.id
             WHERE {VISIBLE}
               AND r.state IN ('delivered','claimed','read','replied','completed')
               AND (?3=0 OR r.state='delivered')
               AND (?4 IS NULL OR m.thread_id=?4)
               AND (?5 IS NULL OR m.created_at_ms<?5 OR (m.created_at_ms=?5 AND m.id<?6))
             ORDER BY m.created_at_ms DESC, m.id DESC
             LIMIT ?7"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![
                viewer.agent,
                session,
                i64::from(query.unread_only),
                query.thread,
                cursor_at,
                cursor_id,
                query.limit as i64,
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, Option<i64>>(9)?,
                    row.get::<_, Option<i64>>(10)?,
                    row.get::<_, String>(11)?,
                    row.get::<_, String>(12)?,
                    row.get::<_, Option<String>>(13)?,
                    row.get::<_, Option<String>>(14)?,
                    row.get::<_, String>(15)?,
                ))
            },
        )
        .map_err(|error| error.to_string())?;
    let mut items = Vec::new();
    let mut next_cursor = None;
    for row in rows {
        let (
            id,
            thread_id,
            reply_to,
            kind,
            from_agent,
            from_session,
            from_turn,
            body,
            created_at_ms,
            expires_at_ms,
            reply_by_ms,
            to_kind,
            to_value,
            to_agent,
            to_session,
            state,
        ) = row.map_err(|error| error.to_string())?;
        let body: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
        items.push(item(
            &id,
            &thread_id,
            reply_to.as_deref(),
            &kind,
            (&from_agent, from_session.as_deref(), from_turn.as_deref()),
            &body,
            created_at_ms,
            expires_at_ms,
            reply_by_ms,
            json!({"kind":to_kind,"value":to_value,"agent":to_agent,"session":to_session}),
            &state,
            query.include_body,
        ));
        next_cursor = Some(format!("{created_at_ms}:{id}"));
        // Reading the inbox is the read: the same row is not handed out again.
        if store::mark_read(db, &id, &to_kind, &to_value, now).unwrap_or(false) {
            let _ = store::refresh_message_state(db, &id);
        }
    }
    if items.len() < query.limit {
        next_cursor = None;
    }
    Ok((items, next_cursor, unread, held))
}

/// One message a caller may see in a thread: its own, or one it was handed and
/// may already read. A message still waiting for the person, or addressed to
/// the person, is not part of that view even when the caller is in the thread.
const THREAD_ITEM: &str = "m.from_agent=?1 OR EXISTS(
    SELECT 1 FROM agent_message_recipient r WHERE r.message_id=m.id
      AND r.to_kind<>'user' AND r.to_agent=?1
      AND (r.to_session IS NULL OR r.to_session=?2)
      AND r.state IN ('delivered','claimed','read','replied','completed'))";

pub(super) fn thread(
    db: &Connection,
    viewer: Option<&Viewer>,
    thread_id: &str,
    limit: usize,
    cursor: Option<&str>,
    include_body: bool,
) -> Result<Vec<Value>, String> {
    let (agent, session, scoped) = match viewer {
        Some(viewer) => (viewer.agent, viewer.session.unwrap_or(""), true),
        None => ("", "", false),
    };
    if scoped {
        let visible: Option<i64> = db
            .query_row(
                &format!(
                    "SELECT 1 FROM agent_message m
                     WHERE m.thread_id=?3 AND ({THREAD_ITEM}) LIMIT 1"
                ),
                params![agent, session, thread_id],
                |row| row.get(0),
            )
            .ok();
        if visible.is_none() {
            return Err(super::text(
                "这个线程不属于调用者",
                "This thread does not belong to the calling session",
            ));
        }
    }
    let (cursor_at, cursor_id) = cursor
        .and_then(parse_cursor)
        .map(|(at, id)| (Some(at), Some(id)))
        .unwrap_or((None, None));
    let mut statement = db
        .prepare(&format!(
            "SELECT m.id,m.thread_id,m.reply_to,m.kind,m.from_agent,m.from_session,m.from_turn,
                m.body,m.created_at_ms,m.expires_at_ms,m.reply_by_ms,m.state
             FROM agent_message m
             WHERE m.thread_id=?3
               AND (?4 IS NULL OR m.created_at_ms>?4 OR (m.created_at_ms=?4 AND m.id>?5))
               AND (?6=0 OR {THREAD_ITEM})
             ORDER BY m.created_at_ms ASC, m.id ASC LIMIT ?7"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![
                agent,
                session,
                thread_id,
                cursor_at,
                cursor_id,
                i64::from(scoped),
                limit as i64
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, Option<i64>>(9)?,
                    row.get::<_, Option<i64>>(10)?,
                    row.get::<_, String>(11)?,
                ))
            },
        )
        .map_err(|error| error.to_string())?;
    let mut items = Vec::new();
    for row in rows {
        let (
            id,
            thread_id,
            reply_to,
            kind,
            from_agent,
            from_session,
            from_turn,
            body,
            created_at_ms,
            expires_at_ms,
            reply_by_ms,
            state,
        ) = row.map_err(|error| error.to_string())?;
        let body: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
        let mut value = item(
            &id,
            &thread_id,
            reply_to.as_deref(),
            &kind,
            (&from_agent, from_session.as_deref(), from_turn.as_deref()),
            &body,
            created_at_ms,
            expires_at_ms,
            reply_by_ms,
            Value::Null,
            &state,
            include_body,
        );
        value["to"] = recipients(db, &id)?;
        items.push(value);
    }
    Ok(items)
}

/// The person's page: every message, newest first, with its recipients. Not a
/// participant's inbox, so it shows what is held and what was addressed to the
/// person too; `held_only` is the approval queue and `unread_only` the person's
/// own unread mail.
pub(super) fn page(
    db: &Connection,
    limit: usize,
    cursor: Option<&str>,
    thread: Option<&str>,
    held_only: bool,
    unread_only: bool,
) -> Result<(Vec<Value>, Option<String>), String> {
    let (cursor_at, cursor_id) = cursor
        .and_then(parse_cursor)
        .map(|(at, id)| (Some(at), Some(id)))
        .unwrap_or((None, None));
    let mut statement = db
        .prepare(
            "SELECT id,thread_id,reply_to,kind,from_agent,from_session,from_turn,body,
                created_at_ms,expires_at_ms,reply_by_ms,state
             FROM agent_message
             WHERE (?1 IS NULL OR thread_id=?1)
               AND (?2 IS NULL OR created_at_ms<?2 OR (created_at_ms=?2 AND id<?3))
               AND (?5=0 OR EXISTS(
                    SELECT 1 FROM agent_message_recipient r
                    WHERE r.message_id=agent_message.id AND r.state='held'))
               AND (?6=0 OR EXISTS(
                    SELECT 1 FROM agent_message_recipient r
                    WHERE r.message_id=agent_message.id AND r.to_kind='user'
                      AND r.state='delivered'))
             ORDER BY created_at_ms DESC, id DESC LIMIT ?4",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![
                thread,
                cursor_at,
                cursor_id,
                limit as i64,
                i64::from(held_only),
                i64::from(unread_only)
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, Option<i64>>(9)?,
                    row.get::<_, Option<i64>>(10)?,
                    row.get::<_, String>(11)?,
                ))
            },
        )
        .map_err(|error| error.to_string())?;
    let mut items = Vec::new();
    let mut next_cursor = None;
    for row in rows {
        let (
            id,
            thread_id,
            reply_to,
            kind,
            from_agent,
            from_session,
            from_turn,
            body,
            created_at_ms,
            expires_at_ms,
            reply_by_ms,
            state,
        ) = row.map_err(|error| error.to_string())?;
        let body: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
        let mut value = item(
            &id,
            &thread_id,
            reply_to.as_deref(),
            &kind,
            (&from_agent, from_session.as_deref(), from_turn.as_deref()),
            &body,
            created_at_ms,
            expires_at_ms,
            reply_by_ms,
            Value::Null,
            &state,
            true,
        );
        value["to"] = recipients(db, &id)?;
        next_cursor = Some(format!("{created_at_ms}:{id}"));
        items.push(value);
    }
    if items.len() < limit {
        next_cursor = None;
    }
    Ok((items, next_cursor))
}

/// The numbers the snapshot marks carry, plus the person's own unread mail, so
/// a filtered page agrees with the marks even when it shows only its own limit.
pub(super) fn counts(db: &Connection) -> Value {
    json!({
        "held": count(db, "SELECT count(*) FROM agent_message_recipient WHERE state='held'"),
        "unread": count(db, "SELECT count(*) FROM agent_message_recipient WHERE state='delivered'"),
        "userUnread": count(db, "SELECT count(*) FROM agent_message_recipient WHERE state='delivered' AND to_kind='user'"),
        "total": count(db, "SELECT count(*) FROM agent_message"),
    })
}

/// Every pair policy the person set, so an always-allow can be listed and
/// revoked. Bounded; the ledger only keeps one row per pair.
pub(super) fn permissions(db: &Connection) -> Value {
    let mut rows = Vec::new();
    if let Ok(mut statement) = db.prepare(
        "SELECT from_agent,to_agent,policy,updated_at_ms FROM agent_message_permission
         ORDER BY from_agent,to_agent LIMIT 200",
    ) {
        if let Ok(found) = statement.query_map([], |row| {
            Ok(json!({
                "fromAgent":row.get::<_, String>(0)?,
                "toAgent":row.get::<_, String>(1)?,
                "policy":row.get::<_, String>(2)?,
                "updatedAt":super::timestamp(row.get(3)?),
            }))
        }) {
            rows.extend(found.filter_map(Result::ok));
        }
    }
    Value::Array(rows)
}

/// At most three recipients of one message, and how many there are, for a
/// snapshot line's "sent to whom".
fn recipient_summary(db: &Connection, message_id: &str) -> (Value, i64) {
    let mut rows = Vec::new();
    let mut total = 0i64;
    if let Ok(mut statement) = db.prepare(
        "SELECT to_kind,to_value,to_agent,to_session FROM agent_message_recipient
         WHERE message_id=?1 ORDER BY to_kind,to_value",
    ) {
        if let Ok(found) = statement.query_map([message_id], |row| {
            Ok(json!({
                "kind":row.get::<_, String>(0)?,
                "value":row.get::<_, String>(1)?,
                "agent":row.get::<_, Option<String>>(2)?,
                "session":row.get::<_, Option<String>>(3)?,
            }))
        }) {
            for (index, row) in found.filter_map(Result::ok).enumerate() {
                total += 1;
                if index < 3 {
                    rows.push(row);
                }
            }
        }
    }
    (Value::Array(rows), total)
}

fn recipients(db: &Connection, message_id: &str) -> Result<Value, String> {
    let mut statement = db
        .prepare(
            "SELECT to_kind,to_value,to_agent,to_session,state FROM agent_message_recipient
             WHERE message_id=?1 ORDER BY to_kind,to_value",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([message_id], |row| {
            Ok(json!({
                "kind":row.get::<_, String>(0)?,
                "value":row.get::<_, String>(1)?,
                "agent":row.get::<_, Option<String>>(2)?,
                "session":row.get::<_, Option<String>>(3)?,
                "state":row.get::<_, String>(4)?,
            }))
        })
        .map_err(|error| error.to_string())?;
    Ok(Value::Array(rows.filter_map(Result::ok).collect()))
}

#[allow(clippy::too_many_arguments)]
fn item(
    id: &str,
    thread_id: &str,
    reply_to: Option<&str>,
    kind: &str,
    from: (&str, Option<&str>, Option<&str>),
    body: &Value,
    created_at_ms: i64,
    expires_at_ms: Option<i64>,
    reply_by_ms: Option<i64>,
    to: Value,
    state: &str,
    include_body: bool,
) -> Value {
    let purged = body["purged"] == true;
    let mut value = json!({
        "id":id,
        "threadId":thread_id,
        "replyTo":reply_to,
        "kind":kind,
        "from":{"agent":from.0,"session":from.1,"turn":from.2,"verified":from.1.is_some()},
        "state":state,
        "subject":if purged { Value::Null } else { body["subject"].clone() },
        "createdAt":super::timestamp(created_at_ms),
        "expiresAt":expires_at_ms.map(super::timestamp),
        "replyBy":reply_by_ms.map(super::timestamp),
        "actions":actions(kind, state),
    });
    if include_body {
        value["text"] = if purged {
            Value::Null
        } else {
            body["text"].clone()
        };
        value["artifacts"] = if purged {
            json!([])
        } else {
            body["artifacts"].clone()
        };
        value["constraints"] = if purged {
            json!([])
        } else {
            body["constraints"].clone()
        };
    }
    if !to.is_null() {
        value["to"] = to;
    }
    value
}

fn actions(kind: &str, state: &str) -> Vec<&'static str> {
    let mut actions = Vec::new();
    match state {
        DELIVERED => {
            actions.push("claim");
            actions.push("ack");
        }
        "claimed" => actions.push("ack"),
        "read" => actions.push("ack"),
        _ => {}
    }
    if (kind == "request" || kind == "handoff") && matches!(state, DELIVERED | "claimed" | "read") {
        actions.push("reply");
    }
    actions
}

/// The bounded section the snapshot carries: counts for marks and settings,
/// and the five newest messages with their text cut to 200 characters. Off,
/// or waiting for the person, or addressed to the person: no section, no words.
pub(super) fn snapshot(db: &Connection, revision: u64, paused: bool, enabled: bool) -> Value {
    let empty = || {
        json!({"revision":revision,"unread":0,"userUnread":0,"held":0,"byAgent":{},
            "latest":[],"paused":paused})
    };
    if !enabled {
        return empty();
    }
    let unread = count(
        db,
        "SELECT count(*) FROM agent_message_recipient WHERE state='delivered'",
    );
    let user_unread = count(
        db,
        "SELECT count(*) FROM agent_message_recipient WHERE state='delivered' AND to_kind='user'",
    );
    let held = count(
        db,
        "SELECT count(*) FROM agent_message_recipient WHERE state='held'",
    );
    let mut by_agent = serde_json::Map::new();
    let mut statement = match db.prepare(
        "SELECT to_agent,count(*) FROM agent_message_recipient
         WHERE state='delivered' AND to_kind<>'user' AND to_agent IS NOT NULL
         GROUP BY to_agent",
    ) {
        Ok(statement) => statement,
        Err(_) => return empty(),
    };
    if let Ok(rows) = statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    }) {
        for (agent, count) in rows.filter_map(Result::ok) {
            by_agent.insert(agent, Value::from(count));
        }
    }
    let mut latest = Vec::new();
    if let Ok(mut statement) = db.prepare(
        "SELECT id,thread_id,kind,from_agent,from_session,body,created_at_ms,expires_at_ms,state
         FROM agent_message m
         WHERE EXISTS(SELECT 1 FROM agent_message_recipient r
                      WHERE r.message_id=m.id AND r.to_kind<>'user')
         ORDER BY created_at_ms DESC, id DESC LIMIT 5",
    ) {
        if let Ok(rows) = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, String>(8)?,
            ))
        }) {
            for row in rows.filter_map(Result::ok) {
                let (
                    id,
                    thread_id,
                    kind,
                    from_agent,
                    from_session,
                    body,
                    created_at,
                    expires,
                    state,
                ) = row;
                let body: Value = serde_json::from_str(&body).unwrap_or_else(|_| json!({}));
                let purged = body["purged"] == true;
                // A message waiting for the person is listed so the HUD can
                // say who it is for, but its words stay out of the snapshot.
                let hidden = purged || state == super::HELD;
                let (to, to_count) = recipient_summary(db, &id);
                latest.push(json!({
                    "id":id,
                    "threadId":thread_id,
                    "kind":kind,
                    "from":{"agent":from_agent,"session":from_session,
                        "verified":from_session.is_some()},
                    "state":state,
                    "subject":if hidden { Value::Null } else { body["subject"].clone() },
                    "text":if hidden { Value::Null } else { truncate(&body["text"], 200) },
                    "createdAt":super::timestamp(created_at),
                    "expiresAt":expires.map(super::timestamp),
                    "to":to,
                    "toCount":to_count,
                }));
            }
        }
    }
    json!({"revision":revision,"unread":unread,"userUnread":user_unread,"held":held,
        "byAgent":by_agent,"latest":latest,"paused":paused})
}

/// A snapshot line carries at most this many characters of a message's text.
fn truncate(value: &Value, limit: usize) -> Value {
    match value.as_str() {
        Some(text) => Value::from(text.chars().take(limit).collect::<String>()),
        None => Value::Null,
    }
}

fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |row| row.get(0)).unwrap_or(0)
}

fn parse_cursor(cursor: &str) -> Option<(i64, String)> {
    let (at, id) = cursor.split_once(':')?;
    Some((at.parse().ok()?, id.to_owned()))
}
