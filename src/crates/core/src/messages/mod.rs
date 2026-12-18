//! Cross-agent messages: the ledger's message rows, the rules that decide
//! whether one may be sent, and the bounded section a snapshot carries.
//!
//! A message is a fact in `ingestion.sqlite`, written by the ledger's one
//! writer. Nothing here reads a transcript, prices a token, or puts words into
//! a client session: a recipient pulls its inbox in its own turn. `held` is a
//! message state for the person to approve, never a `crate::requests` ticket.
#[cfg(test)]
mod message_tests;
mod policy;
mod store;
mod view;

use crate::{l10n, AgentHudCore};
use chrono::Utc;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

/// Message kinds, as `agent_message.kind` stores them.
pub(crate) const KINDS: [&str; 5] = ["note", "request", "reply", "handoff", "broadcast"];

pub(crate) const QUEUED: &str = "queued";
/// The person, as a ledger sender: never a session, never approved by itself.
pub(crate) const PERSON: &str = "user";
pub(crate) const HELD: &str = "held";
pub(crate) const DELIVERED: &str = "delivered";
pub(crate) const CLAIMED: &str = "claimed";
pub(crate) const READ: &str = "read";
pub(crate) const REPLIED: &str = "replied";
pub(crate) const COMPLETED: &str = "completed";
pub(crate) const EXPIRED: &str = "expired";
pub(crate) const REJECTED: &str = "rejected";

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

/// A claim that is not completed within this returns to the inbox.
const CLAIM_MS: i64 = 10 * MINUTE;
/// Sends without a `dedupeKey` are compared within this bucket.
const DEDUPE_BUCKET_MS: i64 = MINUTE;
const MAX_TEXT: usize = 8_000;
const MAX_SUBJECT: usize = 120;
const MAX_BODY_BYTES: usize = 16 * 1024;
const MAX_ARTIFACTS: usize = 16;
const MAX_CONSTRAINTS: usize = 8;
const MAX_WIDE_RECIPIENTS: usize = 20;
const MAX_THREAD: i64 = 200;
const SESSION_SENDS: usize = 30;
const PAIR_SENDS: usize = 60;
const WIDE_SENDS: usize = 5;
const PAIR_REJECTS: usize = 10;
const SESSION_SPAN: i64 = 5 * MINUTE;
const PAIR_SPAN: i64 = HOUR;
const WIDE_SPAN: i64 = HOUR;

/// The app's own text, in the interface language.
pub(crate) fn text(zh: &str, en: &str) -> String {
    l10n::text(zh, en)
}

/// A participant is a session, with its agent kind and the turn that called.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Participant {
    pub agent: String,
    pub session: Option<String>,
    pub turn: Option<String>,
}

impl Participant {
    /// The identity the relay names in `caller`. An argument is never an
    /// identity: any `from*` parameter refuses the call instead of being read.
    pub(crate) fn caller(params: &Value) -> Result<Self, String> {
        if let Some(object) = params.as_object() {
            if let Some(key) = object
                .keys()
                .find(|key| key.to_ascii_lowercase().starts_with("from"))
            {
                return Err(format!(
                    "{key} is not accepted: the sender is the calling session, never an argument"
                ));
            }
        }
        let caller = params
            .get("caller")
            .filter(|value| value.is_object())
            .ok_or_else(|| {
                text(
                    "无法判定调用者：请通过 Agent HUD 的 MCP 中继调用消息工具",
                    "The calling session could not be identified; call message tools through Agent HUD's MCP relay",
                )
            })?;
        let agent = caller["client"].as_str().unwrap_or_default();
        if !valid_name(agent, 64) {
            return Err(text(
                "调用者没有合法的 Agent 标识",
                "The caller names no valid agent",
            ));
        }
        let field = |key: &str| {
            caller[key]
                .as_str()
                .filter(|value| {
                    !value.is_empty() && value.len() <= 200 && !value.chars().any(char::is_control)
                })
                .map(str::to_owned)
        };
        Ok(Self {
            agent: agent.to_owned(),
            session: field("sessionId"),
            turn: field("turnId"),
        })
    }

    /// The string a claim records: the session when it has one.
    fn identity(&self) -> String {
        match &self.session {
            Some(session) => format!("{}:{session}", self.agent),
            None => format!("{}:", self.agent),
        }
    }
}

fn valid_name(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Selector {
    Session(String, String),
    Agent(String),
    Channel(String),
    Broadcast,
    Parent,
    Children,
    User,
}

impl Selector {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "broadcast" => return Ok(Self::Broadcast),
            "parent" => return Ok(Self::Parent),
            "children" => return Ok(Self::Children),
            "user" => return Ok(Self::User),
            _ => {}
        }
        if let Some(rest) = raw.strip_prefix("session:") {
            let (agent, session) = rest.split_once('/').ok_or_else(|| {
                text(
                    "session: 需要 <agent>/<sessionId>",
                    "session: takes <agent>/<sessionId>",
                )
            })?;
            if !valid_name(agent, 64) || session.is_empty() || session.len() > 200 {
                return Err(text("会话选择器无效", "The session selector is invalid"));
            }
            return Ok(Self::Session(agent.into(), session.into()));
        }
        if let Some(name) = raw.strip_prefix("agent:") {
            if !valid_name(name, 64) {
                return Err(text("Agent 选择器无效", "The agent selector is invalid"));
            }
            return Ok(Self::Agent(name.into()));
        }
        if let Some(name) = raw.strip_prefix("channel:") {
            if !valid_name(name, 64) {
                return Err(text("频道选择器无效", "The channel selector is invalid"));
            }
            return Ok(Self::Channel(name.into()));
        }
        Err(format!(
            "{raw} is not an address; use session:<agent>/<id>, agent:<id>, channel:<name>, broadcast, parent, children or user"
        ))
    }

    fn wide(&self) -> bool {
        matches!(self, Self::Broadcast | Self::Channel(_))
    }
}

/// One recipient row the send will write.
struct Target {
    kind: &'static str,
    value: String,
    agent: Option<String>,
    session: Option<String>,
    /// The channel a channel row belongs to, kept in the recipient's `reason`.
    channel: Option<String>,
}

/// What a message operation may see of the app: the ledger, the agents turned
/// on, the configured channels and the switches. Built per call, never stored.
pub(crate) struct Ledger<'a> {
    pub db: &'a Connection,
    pub agents: &'a [String],
    pub channels: &'a HashMap<String, Vec<String>>,
    pub broadcast: bool,
    pub paused: bool,
    pub now: i64,
}

#[derive(Default)]
pub(crate) struct Hub {
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    sequence: u64,
    revision: u64,
    session_sends: HashMap<String, VecDeque<i64>>,
    pair_sends: HashMap<(String, String), VecDeque<i64>>,
    wide_sends: VecDeque<i64>,
    pair_rejects: HashMap<(String, String), VecDeque<i64>>,
    purged_at: Option<i64>,
}

impl Hub {
    /// Bumped by every write, so a snapshot re-renders after one.
    pub(crate) fn revision(&self) -> u64 {
        self.lock().revision
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn bump(&self) {
        let mut state = self.lock();
        state.revision = state.revision.wrapping_add(1);
    }

    fn next_id(&self, now: i64) -> String {
        let mut state = self.lock();
        state.sequence = state.sequence.wrapping_add(1);
        format!("m_{now}_{}", state.sequence)
    }

    pub(crate) fn send(
        &self,
        ledger: &Ledger<'_>,
        from: &Participant,
        params: &Value,
    ) -> Result<Value, String> {
        self.compose(ledger, from, params, false)
    }

    /// The person's own message: no pair policy, no approval and no budget. It
    /// still lands in the recipient's ledger inbox, never in their session.
    pub(crate) fn send_as_person(
        &self,
        ledger: &Ledger<'_>,
        params: &Value,
    ) -> Result<Value, String> {
        let person = Participant {
            agent: PERSON.to_owned(),
            session: None,
            turn: None,
        };
        self.compose(ledger, &person, params, true)
    }

    fn compose(
        &self,
        ledger: &Ledger<'_>,
        from: &Participant,
        params: &Value,
        person: bool,
    ) -> Result<Value, String> {
        let now = ledger.now;
        let to = required_str(params, "to")?;
        let selector = Selector::parse(to)?;
        if person && !matches!(selector, Selector::Agent(_) | Selector::Session(_, _)) {
            return Err(text(
                "人只能发给一个 Agent 或一个会话",
                "The person's message goes to one agent or one session",
            ));
        }
        let mut kind = params.get("kind").and_then(Value::as_str).unwrap_or("note");
        if params["expectReply"] == true && kind == "note" {
            kind = "request";
        }
        if !KINDS.contains(&kind) {
            return Err(text(
                "未知的消息类型",
                "The message kind is not one of note, request, reply, handoff or broadcast",
            ));
        }
        let reply_to = params
            .get("replyTo")
            .and_then(Value::as_str)
            .map(str::to_owned);
        if kind == "reply" && reply_to.is_none() {
            return Err(text(
                "reply 必须带 replyTo",
                "A reply needs the message it answers in replyTo",
            ));
        }
        let (body, hits) = build_body(params)?;
        let redactions = policy::redaction_counts(&hits);
        if kind == "handoff" {
            check_handoff(ledger.db, &body)?;
        }
        let wide = selector.wide();
        if wide && !ledger.broadcast {
            return Ok(refused(
                "broadcast_off",
                None,
                text(
                    "广播默认关闭；请在 Agent HUD 设置中打开后再发送",
                    "Broadcast is off by default; turn it on in Agent HUD's settings first",
                ),
            ));
        }
        let targets = targets(ledger, from, &selector)?;
        if targets.is_empty() {
            return Ok(refused(
                "no_recipient",
                None,
                text(
                    "没有可接收这条消息的 Agent",
                    "No agent can receive this message",
                ),
            ));
        }
        if wide && targets.len() > MAX_WIDE_RECIPIENTS {
            return Err(format!(
                "A broadcast reaches at most {MAX_WIDE_RECIPIENTS} agents; this one reaches {}",
                targets.len()
            ));
        }
        let send_again = params["sendAgain"] == true;
        let dedupe_key = if send_again {
            None
        } else {
            Some(match params["dedupeKey"].as_str() {
                Some(key) if !key.is_empty() && key.len() <= 200 => key.to_owned(),
                Some(_) => {
                    return Err(text(
                        "dedupeKey 必须是 200 字符以内的非空文本",
                        "dedupeKey must be non-empty text of at most 200 characters",
                    ))
                }
                None => derived_key(from, to, kind, body["text"].as_str().unwrap_or(""), now),
            })
        };
        if let Some(key) = &dedupe_key {
            if let Some((id, thread_id, state, expires)) =
                store::find_dedupe(ledger.db, &from.agent, from.session.as_deref(), key)
                    .map_err(|error| error.to_string())?
            {
                return Ok(json!({
                    "id":id,"threadId":thread_id,"state":state,
                    "expiresAt":expires.map(timestamp),"deliveredTo":[],
                    "duplicate":true,"redacted":redactions,
                }));
            }
        }

        // The budgets are counted in memory and pruned by their own span; a
        // restart clears them, which the audit's own counts still record. The
        // person's own messages have no budget.
        let session_key = format!("{}:{}", from.agent, from.session.as_deref().unwrap_or(""));
        let mut refused_budget = None;
        if !person {
            let mut state = self.lock();
            policy::prune(
                state.session_sends.entry(session_key.clone()).or_default(),
                now,
                SESSION_SPAN,
            );
            policy::prune(&mut state.wide_sends, now, WIDE_SPAN);
            let session = state.session_sends.get(&session_key);
            if session.is_some_and(|window| window.len() >= SESSION_SENDS) {
                refused_budget = session
                    .and_then(|window| policy::retry_after(window, now, SESSION_SPAN))
                    .map(|seconds| {
                        refused(
                            "rate",
                            Some(seconds),
                            text(
                                "这个会话发送得太频繁，请稍后再试",
                                "This session is sending too often; try again later",
                            ),
                        )
                    });
            }
            if refused_budget.is_none() && wide && state.wide_sends.len() >= WIDE_SENDS {
                refused_budget =
                    policy::retry_after(&state.wide_sends, now, WIDE_SPAN).map(|seconds| {
                        refused(
                            "rate",
                            Some(seconds),
                            text(
                                "广播/频道发送得太频繁，请稍后再试",
                                "Broadcasts and channels are being used too often; try again later",
                            ),
                        )
                    });
            }
            if refused_budget.is_none() {
                for target in targets.iter().filter_map(|target| target.agent.as_ref()) {
                    let pair = (from.agent.clone(), target.clone());
                    let over = {
                        let window = state.pair_sends.entry(pair.clone()).or_default();
                        policy::prune(window, now, PAIR_SPAN);
                        if window.len() >= PAIR_SENDS {
                            policy::retry_after(window, now, PAIR_SPAN)
                        } else {
                            None
                        }
                    };
                    if let Some(seconds) = over {
                        refused_budget = Some(refused("rate", Some(seconds), text(
                            "这一对 Agent 的消息太多，请稍后再试",
                            "This pair of agents is exchanging too many messages; try again later",
                        )));
                        break;
                    }
                    let blocked = {
                        let rejects = state.pair_rejects.entry(pair).or_default();
                        policy::prune(rejects, now, PAIR_SPAN);
                        rejects.len() >= PAIR_REJECTS
                    };
                    if blocked {
                        refused_budget = Some(refused(
                            "blocked",
                            None,
                            text(
                                "这一对 Agent 连续被拒，已被暂停；请在设置中恢复",
                                "This pair was refused repeatedly and is paused; restore it in settings",
                            ),
                        ));
                        break;
                    }
                }
            }
        }
        if let Some(refusal) = refused_budget {
            return Ok(refusal);
        }

        // A reply to a message that reached this session is not a first
        // contact, so it is not held again; a denied pair stays denied.
        let answered = match (&reply_to, kind) {
            (Some(id), "reply") => {
                store::recipient_state(ledger.db, id, &from.agent, from.session.as_deref())
                    .ok()
                    .flatten()
                    .is_some_and(|(_, _, state, _, _)| {
                        [DELIVERED, CLAIMED, READ, REPLIED, COMPLETED].contains(&state.as_str())
                    })
            }
            _ => false,
        };

        let mut accepted = Vec::new();
        let mut denied = Vec::new();
        let mut held = 0usize;
        let mut policy_seen = "allow";
        for target in targets {
            if person {
                // What the person writes is already approved.
                accepted.push((target, DELIVERED.to_owned()));
                continue;
            }
            let Some(agent) = target.agent.clone() else {
                // The person's own inbox is never governed by a pair policy.
                accepted.push((target, DELIVERED.to_owned()));
                continue;
            };
            let pair_policy = store::permission(ledger.db, &from.agent, &agent)
                .map_err(|error| error.to_string())?;
            if pair_policy == "deny" {
                denied.push(agent);
                continue;
            }
            if pair_policy == "ask" {
                policy_seen = "ask";
            }
            let first = !store::pair_has_history(ledger.db, &from.agent, &agent)
                .map_err(|error| error.to_string())?;
            let state = if ledger.paused
                || wide
                || (first && !answered)
                || (pair_policy == "ask" && !answered)
            {
                held += 1;
                HELD
            } else {
                DELIVERED
            };
            accepted.push((target, state.to_owned()));
        }
        if accepted.is_empty() {
            for agent in &denied {
                let _ = store::audit(
                    ledger.db,
                    now,
                    "agent",
                    &from.agent,
                    "deny",
                    None,
                    &json!({"to":agent,"kind":kind}),
                );
            }
            let mut state = self.lock();
            for agent in &denied {
                policy::record(
                    state
                        .pair_rejects
                        .entry((from.agent.clone(), agent.clone()))
                        .or_default(),
                    now,
                    PAIR_SPAN,
                    PAIR_REJECTS,
                );
            }
            drop(state);
            return Ok(refused(
                "denied",
                None,
                text(
                    "接收方拒绝了来自这个 Agent 的消息",
                    "The recipient denied messages from this agent",
                ),
            ));
        }

        let id = self.next_id(now);
        let thread_id = match &reply_to {
            Some(reply_to) => store::message(ledger.db, reply_to)
                .map_err(|error| error.to_string())?
                .map(|message| message.thread_id)
                .unwrap_or_else(|| id.clone()),
            None => id.clone(),
        };
        if reply_to.is_some() {
            let messages =
                store::thread_len(ledger.db, &thread_id).map_err(|error| error.to_string())?;
            if messages >= MAX_THREAD {
                return Err(text(
                    "这个线程已经有 200 条消息，请开一个新线程",
                    "This thread already has 200 messages; start a new one",
                ));
            }
        }
        let ttl_ms = ttl_ms(kind, params)?;
        let reply_by = params["replyByMinutes"]
            .as_u64()
            .map(|minutes| now + (minutes.clamp(1, 10_080) as i64) * MINUTE);
        let expires_at = Some(reply_by.map_or(now + ttl_ms, |reply| reply.min(now + ttl_ms)));
        let state_name = aggregate(
            &accepted
                .iter()
                .map(|(_, state)| state.clone())
                .collect::<Vec<_>>(),
        );
        let digest = policy::sha256_hex(&body.to_string());
        let message = store::NewMessage {
            id: id.clone(),
            thread_id: thread_id.clone(),
            reply_to: reply_to.clone(),
            kind: kind.to_owned(),
            from_agent: from.agent.clone(),
            from_session: from.session.clone(),
            from_turn: from.turn.clone(),
            created_by: if person { "user" } else { "agent" }.to_owned(),
            body: body.to_string(),
            digest: digest.clone(),
            dedupe_key: dedupe_key.clone(),
            created_at_ms: now,
            expires_at_ms: expires_at,
            reply_by_ms: reply_by,
            state: state_name.clone(),
            policy: policy_seen.to_owned(),
        };
        let transaction = ledger
            .db
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        store::insert_message(&transaction, &message).map_err(|error| error.to_string())?;
        for (target, recipient_state) in &accepted {
            store::insert_recipient(
                &transaction,
                &id,
                target.kind,
                &target.value,
                target.agent.as_deref(),
                target.session.as_deref(),
                recipient_state,
                target.channel.as_deref(),
                now,
            )
            .map_err(|error| error.to_string())?;
        }
        store::refresh_message_state(&transaction, &id).map_err(|error| error.to_string())?;
        store::audit(
            &transaction,
            now,
            if person { "user" } else { "agent" },
            if person { "user" } else { &from.agent },
            "create",
            Some(&id),
            &json!({
                "to":to,"kind":kind,"state":state_name,"recipients":accepted.len(),
                "held":held,"denied":denied,"digest":digest,
            }),
        )
        .map_err(|error| error.to_string())?;
        if !hits.is_empty() {
            store::audit(
                &transaction,
                now,
                "system",
                "redaction",
                "redact",
                Some(&id),
                &redactions,
            )
            .map_err(|error| error.to_string())?;
        }
        transaction.commit().map_err(|error| error.to_string())?;

        {
            let mut state = self.lock();
            if !person {
                policy::record(
                    state.session_sends.entry(session_key).or_default(),
                    now,
                    SESSION_SPAN,
                    SESSION_SENDS,
                );
                if wide {
                    policy::record(&mut state.wide_sends, now, WIDE_SPAN, WIDE_SENDS);
                }
                for target in accepted
                    .iter()
                    .filter_map(|(target, _)| target.agent.as_ref())
                {
                    policy::record(
                        state
                            .pair_sends
                            .entry((from.agent.clone(), target.clone()))
                            .or_default(),
                        now,
                        PAIR_SPAN,
                        PAIR_SENDS,
                    );
                }
            }
            state.revision = state.revision.wrapping_add(1);
        }

        let delivered_to = accepted
            .iter()
            .map(|(target, state)| {
                json!({"agent":target.agent,"session":target.session,"state":state})
            })
            .collect::<Vec<_>>();
        let mut reply = json!({
            "id":id,"threadId":thread_id,"state":state_name,"expiresAt":expires_at.map(timestamp),
            "deliveredTo":delivered_to,"duplicate":false,"redacted":redactions,
        });
        if !denied.is_empty() {
            reply["deniedTo"] = json!(denied);
        }
        Ok(reply)
    }

    pub(crate) fn inbox(
        &self,
        ledger: &Ledger<'_>,
        viewer: &Participant,
        params: &Value,
    ) -> Result<Value, String> {
        let query = view::InboxQuery {
            thread: params["threadId"].as_str(),
            limit: params["limit"]
                .as_u64()
                .map(|limit| limit.clamp(1, 20) as usize)
                .unwrap_or(20),
            cursor: params["after"].as_str(),
            include_body: params["includeBody"].as_bool().unwrap_or(true),
            unread_only: params["unreadOnly"].as_bool().unwrap_or(true),
        };
        let viewer = view::Viewer {
            agent: &viewer.agent,
            session: viewer.session.as_deref(),
        };
        let (items, next_cursor, unread, held) =
            view::inbox(ledger.db, &viewer, &query, ledger.now)?;
        if !items.is_empty() {
            self.bump();
        }
        Ok(
            json!({"items":items,"nextCursor":next_cursor,"unread":unread,"held":held,
            "notice":if held>0 {
                Some(text(
                    "有消息在等待用户的批准，批准前不会交给收件方。",
                    "Messages are waiting for the person's approval; they are not handed over before it.",
                ))
            } else {
                None
            }}),
        )
    }

    pub(crate) fn claim(
        &self,
        ledger: &Ledger<'_>,
        viewer: &Participant,
        params: &Value,
    ) -> Result<Value, String> {
        let id = required_str(params, "id")?;
        let message = store::message(ledger.db, id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| text("没有这条消息", "No such message"))?;
        let (to_kind, to_value, state, claimed_by, _) =
            store::recipient_state(ledger.db, id, &viewer.agent, viewer.session.as_deref())
                .map_err(|error| error.to_string())?
                .ok_or_else(|| {
                    text(
                        "这条消息不在调用者的收件箱",
                        "This message is not in the caller's inbox",
                    )
                })?;
        match state.as_str() {
            HELD => {
                return Err(text(
                    "这条消息还在等待用户的批准",
                    "This message is still waiting for the user's approval",
                ))
            }
            EXPIRED | REJECTED => {
                return Err(text("这条消息已结束", "This message has already ended"))
            }
            CLAIMED => {
                let mine = claimed_by.as_deref() == Some(viewer.identity().as_str());
                return Ok(json!({
                    "id":id,"threadId":message.thread_id,"kind":message.kind,
                    "state":CLAIMED,"claimExpiresIn":CLAIM_MS / 1000,
                    "alreadyClaimedBy":if mine { Value::Null } else { json!(claimed_by) },
                    "body":if mine { body_of(&message.body) } else { Value::Null },
                }));
            }
            _ => {}
        }
        let claimed = viewer.identity();
        // The claim, the message's aggregate state and its audit row move
        // together, and the state guard keeps a second caller out even if the
        // ledger ever gains another connection.
        let transaction = ledger
            .db
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        let updated = transaction
            .execute(
                "UPDATE agent_message_recipient SET state='claimed',claimed_by=?4,claimed_at_ms=?5
                 WHERE message_id=?1 AND to_kind=?2 AND to_value=?3
                   AND state IN ('delivered','read')",
                rusqlite::params![id, to_kind, to_value, claimed, ledger.now],
            )
            .map_err(|error| error.to_string())?;
        if updated != 1 {
            return Err(text(
                "这条消息已不在可认领的状态",
                "This message is no longer available to claim",
            ));
        }
        store::refresh_message_state(&transaction, id).map_err(|error| error.to_string())?;
        store::audit(
            &transaction,
            ledger.now,
            "agent",
            &viewer.agent,
            "claim",
            Some(id),
            &json!({"by":claimed}),
        )
        .map_err(|error| error.to_string())?;
        transaction.commit().map_err(|error| error.to_string())?;
        self.bump();
        Ok(json!({
            "id":id,"threadId":message.thread_id,"kind":message.kind,"state":CLAIMED,
            "claimExpiresIn":CLAIM_MS / 1000,"body":body_of(&message.body),
        }))
    }

    pub(crate) fn ack(
        &self,
        ledger: &Ledger<'_>,
        viewer: &Participant,
        params: &Value,
    ) -> Result<Value, String> {
        let id = required_str(params, "id")?;
        let state = params["state"].as_str().unwrap_or("read");
        if !matches!(state, "read" | "done") {
            return Err(text(
                "state 只能是 read 或 done",
                "state must be read or done",
            ));
        }
        let message = store::message(ledger.db, id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| text("没有这条消息", "No such message"))?;
        let (to_kind, to_value, current, _, _) =
            store::recipient_state(ledger.db, id, &viewer.agent, viewer.session.as_deref())
                .map_err(|error| error.to_string())?
                .ok_or_else(|| {
                    text(
                        "这条消息不在调用者的收件箱",
                        "This message is not in the caller's inbox",
                    )
                })?;
        if state == "done"
            && message.kind == "handoff"
            && !matches!(current.as_str(), CLAIMED | COMPLETED)
        {
            return Err(text(
                "交接必须先 claim 才能完成",
                "A handoff must be claimed before it is completed",
            ));
        }
        let never = matches!(current.as_str(), HELD);
        if never {
            return Err(text(
                "这条消息还在等待用户的批准",
                "This message is still waiting for the user's approval",
            ));
        }
        let target_state = match (state, current.as_str()) {
            ("done", COMPLETED) | ("read", READ) => None,
            ("done", _) => Some(COMPLETED),
            ("read", DELIVERED) => Some(READ),
            ("read", CLAIMED) => Some(CLAIMED),
            ("read", _) => None,
            _ => None,
        };
        if let Some(next) = target_state {
            let sql = if next == COMPLETED {
                "UPDATE agent_message_recipient SET state='completed',replied_at_ms=?4
                 WHERE message_id=?1 AND to_kind=?2 AND to_value=?3"
            } else {
                "UPDATE agent_message_recipient SET state='read',read_at_ms=?4
                 WHERE message_id=?1 AND to_kind=?2 AND to_value=?3"
            };
            let transaction = ledger
                .db
                .unchecked_transaction()
                .map_err(|error| error.to_string())?;
            transaction
                .execute(sql, rusqlite::params![id, to_kind, to_value, ledger.now])
                .map_err(|error| error.to_string())?;
            store::refresh_message_state(&transaction, id).map_err(|error| error.to_string())?;
            store::audit(
                &transaction,
                ledger.now,
                "agent",
                &viewer.agent,
                if next == COMPLETED { "reply" } else { "read" },
                Some(id),
                &json!({"to":next}),
            )
            .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())?;
            self.bump();
        }
        // A completion's words go back to the sender as a reply, so the
        // original session reads them in its own inbox.
        if let Some(result) = params["result"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
        {
            let _ = self.reply(
                ledger,
                viewer,
                &json!({"replyTo":id,"text":result,"kind":"reply"}),
            );
        }
        Ok(json!({"id":id,"state":target_state.unwrap_or(current.as_str())}))
    }

    pub(crate) fn reply(
        &self,
        ledger: &Ledger<'_>,
        viewer: &Participant,
        params: &Value,
    ) -> Result<Value, String> {
        let reply_to = required_str(params, "replyTo")?;
        let original = store::message(ledger.db, reply_to)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| text("没有这条消息", "No such message"))?;
        let (to_kind, to_value, state, ..) = store::recipient_state(
            ledger.db,
            reply_to,
            &viewer.agent,
            viewer.session.as_deref(),
        )
        .map_err(|error| error.to_string())?
        .ok_or_else(|| {
            text(
                "这条消息不在调用者的收件箱",
                "This message is not in the caller's inbox",
            )
        })?;
        if state == HELD {
            return Err(text(
                "这条消息还在等待用户的批准",
                "This message is still waiting for the user's approval",
            ));
        }
        let to = match &original.from_session {
            Some(session) => format!("session:{}/{}", original.from_agent, session),
            None => format!("agent:{}", original.from_agent),
        };
        let mut send = json!({
            "to":to,"kind":"reply","replyTo":reply_to,
            "text":params["text"].clone(),
        });
        for key in ["subject", "artifacts", "constraints", "dedupeKey"] {
            if let Some(value) = params.get(key) {
                send[key] = value.clone();
            }
        }
        let result = self.send(ledger, viewer, &send)?;
        if result["refused"] != true && result["state"] != HELD {
            // The reply is already stored; marking the original answered and
            // recording it move together, so a failure cannot leave the
            // reply sent with the original still looking open.
            let transaction = ledger
                .db
                .unchecked_transaction()
                .map_err(|error| error.to_string())?;
            transaction
                .execute(
                    "UPDATE agent_message_recipient SET state='replied',replied_at_ms=?4
                     WHERE message_id=?1 AND to_kind=?2 AND to_value=?3",
                    rusqlite::params![reply_to, to_kind, to_value, ledger.now],
                )
                .map_err(|error| error.to_string())?;
            store::refresh_message_state(&transaction, reply_to)
                .map_err(|error| error.to_string())?;
            store::audit(
                &transaction,
                ledger.now,
                "agent",
                &viewer.agent,
                "reply",
                Some(reply_to),
                &json!({"id":result["id"]}),
            )
            .map_err(|error| error.to_string())?;
            transaction.commit().map_err(|error| error.to_string())?;
            self.bump();
        }
        Ok(result)
    }

    pub(crate) fn thread(
        &self,
        ledger: &Ledger<'_>,
        viewer: Option<&Participant>,
        params: &Value,
    ) -> Result<Value, String> {
        let thread_id = required_str(params, "threadId")?;
        let viewer = viewer.map(|viewer| view::Viewer {
            agent: &viewer.agent,
            session: viewer.session.as_deref(),
        });
        let limit = params["limit"]
            .as_u64()
            .map(|limit| limit.clamp(1, 50) as usize)
            .unwrap_or(50);
        let items = view::thread(
            ledger.db,
            viewer.as_ref(),
            thread_id,
            limit,
            params["after"].as_str(),
            params["includeBody"].as_bool().unwrap_or(true),
        )?;
        Ok(json!({"threadId":thread_id,"items":items}))
    }

    pub(crate) fn channels(&self, ledger: &Ledger<'_>) -> Result<Value, String> {
        // The settings are what the person configured; the table is their
        // ledger copy, so a channel addressed here is also listed here.
        let stored = store::channels(ledger.db).map_err(|error| error.to_string())?;
        let mut rows = Vec::new();
        for (name, agents) in ledger.channels {
            if stored
                .iter()
                .find(|(known, _)| known == name)
                .is_none_or(|(_, known)| known != agents)
            {
                store::set_channel(ledger.db, name, agents, ledger.now)
                    .map_err(|error| error.to_string())?;
            }
            rows.push(json!({"name":name,"agents":agents}));
        }
        for (name, agents) in &stored {
            if !ledger.channels.contains_key(name) {
                rows.push(json!({"name":name,"agents":agents}));
            }
        }
        Ok(json!({"channels":rows}))
    }

    pub(crate) fn action(&self, ledger: &Ledger<'_>, params: &Value) -> Result<Value, String> {
        let action = required_str(params, "action")?;
        let now = ledger.now;
        match action {
            "approve" | "reject" => {
                let id = required_str(params, "messageId")?;
                let message = store::message(ledger.db, id)
                    .map_err(|error| error.to_string())?
                    .ok_or_else(|| text("没有这条消息", "No such message"))?;
                let next = if action == "approve" {
                    DELIVERED
                } else {
                    REJECTED
                };
                let targets = recipients_of(ledger.db, id)?;
                let transaction = ledger
                    .db
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                for (to_agent, _) in &targets {
                    if action == "approve" {
                        if params["always"] == true {
                            store::set_permission(
                                &transaction,
                                &message.from_agent,
                                to_agent,
                                "allow",
                                now,
                            )
                            .map_err(|error| error.to_string())?;
                        }
                    } else {
                        store::set_permission(
                            &transaction,
                            &message.from_agent,
                            to_agent,
                            "deny",
                            now,
                        )
                        .map_err(|error| error.to_string())?;
                    }
                }
                let changed = transaction
                    .execute(
                        "UPDATE agent_message_recipient SET state=?2,delivered_at_ms=coalesce(delivered_at_ms,?3)
                         WHERE message_id=?1 AND state='held'",
                        rusqlite::params![id, next, now],
                    )
                    .map_err(|error| error.to_string())?;
                store::refresh_message_state(&transaction, id)
                    .map_err(|error| error.to_string())?;
                store::audit(
                    &transaction,
                    now,
                    "user",
                    "user",
                    if action == "approve" {
                        "deliver"
                    } else {
                        "reject"
                    },
                    Some(id),
                    &json!({"always":params["always"] == true,"changed":changed}),
                )
                .map_err(|error| error.to_string())?;
                transaction.commit().map_err(|error| error.to_string())?;
                if action == "reject" {
                    let mut state = self.lock();
                    for (to_agent, _) in &targets {
                        policy::record(
                            state
                                .pair_rejects
                                .entry((message.from_agent.clone(), to_agent.clone()))
                                .or_default(),
                            now,
                            PAIR_SPAN,
                            PAIR_REJECTS,
                        );
                    }
                }
                self.bump();
                Ok(json!({"messageId":id,"state":next,"changed":changed}))
            }
            // The person's own messages are the only rows these two touch: a
            // delivered row in an agent's inbox stays unread until that agent
            // reads it. `ack` is the same read under the name the UI uses.
            "read" | "ack" => {
                let id = required_str(params, "messageId")?;
                let transaction = ledger
                    .db
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let changed = transaction
                    .execute(
                        "UPDATE agent_message_recipient SET state='read',read_at_ms=?2
                         WHERE message_id=?1 AND to_kind='user' AND state='delivered'",
                        rusqlite::params![id, now],
                    )
                    .map_err(|error| error.to_string())?;
                store::refresh_message_state(&transaction, id)
                    .map_err(|error| error.to_string())?;
                store::audit(
                    &transaction,
                    now,
                    "user",
                    "user",
                    "read",
                    Some(id),
                    &json!({"changed":changed}),
                )
                .map_err(|error| error.to_string())?;
                transaction.commit().map_err(|error| error.to_string())?;
                if changed > 0 {
                    self.bump();
                }
                Ok(json!({"messageId":id,"state":READ,"changed":changed}))
            }
            "read_all" => {
                let ids: Vec<String> = {
                    let mut statement = ledger
                        .db
                        .prepare(
                            "SELECT DISTINCT message_id FROM agent_message_recipient
                             WHERE to_kind='user' AND state='delivered'",
                        )
                        .map_err(|error| error.to_string())?;
                    let rows = statement
                        .query_map([], |row| row.get::<_, String>(0))
                        .map_err(|error| error.to_string())?;
                    rows.filter_map(Result::ok).collect()
                };
                if ids.is_empty() {
                    return Ok(json!({"read":0}));
                }
                let transaction = ledger
                    .db
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let changed = transaction
                    .execute(
                        "UPDATE agent_message_recipient SET state='read',read_at_ms=?1
                         WHERE to_kind='user' AND state='delivered'",
                        rusqlite::params![now],
                    )
                    .map_err(|error| error.to_string())?;
                for id in &ids {
                    store::refresh_message_state(&transaction, id)
                        .map_err(|error| error.to_string())?;
                }
                store::audit(
                    &transaction,
                    now,
                    "user",
                    "user",
                    "read",
                    None,
                    &json!({"all":true,"changed":changed}),
                )
                .map_err(|error| error.to_string())?;
                transaction.commit().map_err(|error| error.to_string())?;
                self.bump();
                Ok(json!({"read":changed}))
            }
            // The person writes as `user`, and what they write is approved:
            // it lands in the recipient's inbox straight away. `send` starts a
            // message; `reply` answers one, in its thread.
            "send" => self.send_as_person(ledger, params),
            "reply" => {
                let message_id = required_str(params, "messageId")?;
                let original = store::message(ledger.db, message_id)
                    .map_err(|error| error.to_string())?
                    .ok_or_else(|| text("没有这条消息", "No such message"))?;
                let to = match &original.from_session {
                    Some(session) => format!("session:{}/{}", original.from_agent, session),
                    None => format!("agent:{}", original.from_agent),
                };
                let mut send = json!({
                    "to":to,"kind":"reply","replyTo":message_id,
                    "text":params["text"].clone(),
                });
                for key in ["subject", "artifacts", "constraints"] {
                    if let Some(value) = params.get(key) {
                        send[key] = value.clone();
                    }
                }
                let result = self.send_as_person(ledger, &send)?;
                if result["refused"] != true {
                    let transaction = ledger
                        .db
                        .unchecked_transaction()
                        .map_err(|error| error.to_string())?;
                    let changed = transaction
                        .execute(
                            "UPDATE agent_message_recipient SET state='replied',replied_at_ms=?2
                             WHERE message_id=?1 AND to_kind='user'
                               AND state IN ('delivered','read')",
                            rusqlite::params![message_id, now],
                        )
                        .map_err(|error| error.to_string())?;
                    store::refresh_message_state(&transaction, message_id)
                        .map_err(|error| error.to_string())?;
                    store::audit(
                        &transaction,
                        now,
                        "user",
                        "user",
                        "reply",
                        Some(message_id),
                        &json!({"id":result["id"],"changed":changed}),
                    )
                    .map_err(|error| error.to_string())?;
                    transaction.commit().map_err(|error| error.to_string())?;
                }
                Ok(result)
            }
            "revoke_permission" => {
                let from = required_str(params, "fromAgent")?;
                let to = required_str(params, "toAgent")?;
                store::remove_permission(ledger.db, from, to).map_err(|error| error.to_string())?;
                store::audit(
                    ledger.db,
                    now,
                    "user",
                    "user",
                    "deny",
                    None,
                    &json!({"from":from,"to":to,"revoked":true}),
                )
                .map_err(|error| error.to_string())?;
                self.bump();
                Ok(json!({"fromAgent":from,"toAgent":to,"policy":"ask"}))
            }
            other => Err(format!(
                "{other} is not a message action; use approve, reject, read, read_all, send, reply or revoke_permission"
            )),
        }
    }

    pub(crate) fn page(&self, ledger: &Ledger<'_>, params: &Value) -> Result<Value, String> {
        let limit = params["limit"]
            .as_u64()
            .map(|limit| limit.clamp(1, 50) as usize)
            .unwrap_or(50);
        let (items, next_cursor) = view::page(
            ledger.db,
            limit,
            params["after"].as_str(),
            params["threadId"].as_str(),
            params["heldOnly"] == true,
            params["unreadOnly"] == true,
        )?;
        Ok(json!({"items":items,"nextCursor":next_cursor,
            "counts":view::counts(ledger.db),
            "permissions":view::permissions(ledger.db)}))
    }

    pub(crate) fn snapshot(&self, db: &Connection, paused: bool, enabled: bool) -> Value {
        view::snapshot(db, self.revision(), paused, enabled)
    }

    /// Expiries and lapsed claims are deadlines, not a poll: the collector
    /// calls this with the snapshot's clock, and `next_deadline` wakes it.
    pub(crate) fn sweep(&self, db: &Connection, now: i64) -> bool {
        let mut changed = false;
        let released = db
            .execute(
                "UPDATE agent_message_recipient SET state='delivered',claimed_by=NULL,claimed_at_ms=NULL
                 WHERE state='claimed' AND claimed_at_ms IS NOT NULL AND claimed_at_ms<=?1",
                rusqlite::params![now - CLAIM_MS],
            )
            .unwrap_or(0);
        if released > 0 {
            let _ = store::audit(
                db,
                now,
                "system",
                "expiry",
                "expire",
                None,
                &json!({"claims_released":released}),
            );
            changed = true;
        }
        let mut expired = Vec::new();
        if let Ok(mut statement) = db.prepare(
            "SELECT DISTINCT m.id FROM agent_message m
             JOIN agent_message_recipient r ON r.message_id=m.id
             WHERE m.expires_at_ms IS NOT NULL AND m.expires_at_ms<=?1
               AND r.state IN ('queued','held','delivered','claimed','read')",
        ) {
            if let Ok(rows) = statement.query_map([now], |row| row.get::<_, String>(0)) {
                expired.extend(rows.filter_map(Result::ok));
            }
        }
        for id in expired {
            let _ = db.execute(
                "UPDATE agent_message_recipient SET state='expired'
                 WHERE message_id=?1 AND state IN ('queued','held','delivered','claimed','read')",
                [&id],
            );
            let _ = store::refresh_message_state(db, &id);
            let _ = store::audit(
                db,
                now,
                "system",
                "expiry",
                "expire",
                Some(&id),
                &json!({"at":now}),
            );
            changed = true;
        }
        if self.purge(db, now) {
            changed = true;
        }
        if changed {
            self.bump();
        }
        changed
    }

    /// When a message or a claim next falls due, so the collector wakes then.
    pub(crate) fn next_deadline(&self, db: Option<&Connection>) -> Option<i64> {
        let db = db?;
        let expiry: Option<i64> = db
            .query_row(
                "SELECT min(m.expires_at_ms) FROM agent_message m
                 WHERE m.expires_at_ms IS NOT NULL AND EXISTS(
                    SELECT 1 FROM agent_message_recipient r WHERE r.message_id=m.id
                      AND r.state IN ('queued','held','delivered','claimed','read'))",
                [],
                |row| row.get(0),
            )
            .ok()
            .flatten();
        let claim: Option<i64> = db
            .query_row(
                "SELECT min(claimed_at_ms)+?1 FROM agent_message_recipient WHERE state='claimed'",
                rusqlite::params![CLAIM_MS],
                |row| row.get::<_, Option<i64>>(0),
            )
            .ok()
            .flatten();
        [expiry, claim].into_iter().flatten().min()
    }

    /// Retention, once a day: a terminal message's body becomes
    /// `{"purged":true}` after 30 days, its rows leave after 90, and audit
    /// keeps 90 days. The only delete of a message row, and audit is never
    /// rewritten.
    fn purge(&self, db: &Connection, now: i64) -> bool {
        {
            let mut state = self.lock();
            if state.purged_at.is_some_and(|at| now - at < DAY) {
                return false;
            }
            state.purged_at = Some(now);
        }
        let purged = db
            .execute(
                // A body is cleared once no recipient can still act on it; the
                // aggregate state is not consulted, so a mixed expiry and reply
                // cannot keep a body past its promise.
                "UPDATE agent_message SET body='{\"purged\":true}'
                 WHERE created_at_ms<?1 AND NOT EXISTS(
                    SELECT 1 FROM agent_message_recipient r
                    WHERE r.message_id=agent_message.id
                      AND r.state IN ('queued','held','delivered','claimed','read'))",
                rusqlite::params![now - 30 * DAY],
            )
            .unwrap_or(0);
        let old = now - 90 * DAY;
        let _ = db.execute(
            "DELETE FROM agent_message_recipient WHERE message_id IN
             (SELECT id FROM agent_message WHERE created_at_ms<?1)",
            rusqlite::params![old],
        );
        let removed = db
            .execute(
                "DELETE FROM agent_message WHERE created_at_ms<?1",
                rusqlite::params![old],
            )
            .unwrap_or(0);
        let _ = db.execute(
            "DELETE FROM agent_message_audit WHERE at_ms<?1",
            rusqlite::params![old],
        );
        purged > 0 || removed > 0
    }
}

/// The message state that follows its recipients' states. Any recipient still
/// able to act keeps the message open; once every recipient is finished it is
/// answered, refused, or, when any of them expired, expired.
pub(crate) fn aggregate(states: &[String]) -> String {
    if states.is_empty() {
        return DELIVERED.into();
    }
    let all = |list: &[&str]| states.iter().all(|state| list.contains(&state.as_str()));
    let any = |want: &str| states.iter().any(|state| state == want);
    if any(HELD) {
        return HELD.into();
    }
    if any(QUEUED) {
        return QUEUED.into();
    }
    if any(CLAIMED) {
        return CLAIMED.into();
    }
    if any(DELIVERED) {
        return DELIVERED.into();
    }
    if any(READ) {
        return READ.into();
    }
    if any(EXPIRED) {
        return EXPIRED.into();
    }
    if all(&[REJECTED]) {
        return REJECTED.into();
    }
    if all(&[COMPLETED]) {
        return COMPLETED.into();
    }
    if any(REPLIED) || any(COMPLETED) {
        return REPLIED.into();
    }
    REJECTED.into()
}

/// ISO 8601 for a ledger time, as the snapshot and tools show it.
pub(crate) fn timestamp(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|at| at.to_rfc3339())
        .unwrap_or_default()
}

fn refused(reason: &str, retry_after: Option<i64>, message: String) -> Value {
    json!({
        "refused":true,"reason":reason,"retryAfterSeconds":retry_after,
        "message":message,"state":"refused",
    })
}

fn required_str<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params[key]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("{key} is required"))
}

fn ttl_ms(kind: &str, params: &Value) -> Result<i64, String> {
    if let Some(seconds) = params.get("ttlSeconds") {
        let seconds = seconds
            .as_u64()
            .filter(|seconds| (60..=30 * 86_400).contains(seconds))
            .ok_or_else(|| {
                text(
                    "ttlSeconds 必须在 60 到 2592000 之间",
                    "ttlSeconds must be between 60 and 2592000",
                )
            })?;
        return Ok(seconds as i64 * 1000);
    }
    Ok(match kind {
        "request" | "broadcast" => HOUR,
        "handoff" => 7 * DAY,
        _ => DAY,
    })
}

fn derived_key(from: &Participant, to: &str, kind: &str, text: &str, now: i64) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    format!(
        "auto:{}",
        policy::sha256_hex(&format!(
            "{}|{}|{}|{}|{}|{}",
            from.agent,
            from.session.as_deref().unwrap_or(""),
            to,
            kind,
            normalized,
            now / DEDUPE_BUCKET_MS
        ))
    )
}

/// Validates and redacts the body a message carries: at most 16 KB, 8,000
/// characters of text, 16 artifacts and 8 constraints.
fn build_body(params: &Value) -> Result<(Value, Vec<&'static str>), String> {
    let body_text = params["text"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| text("text 是必填的", "text is required"))?;
    if body_text.chars().count() > MAX_TEXT {
        return Err(text(
            "正文超过 8000 字符",
            "The body is longer than 8,000 characters",
        ));
    }
    let subject = match params.get("subject").and_then(Value::as_str) {
        Some(subject) if subject.chars().count() > MAX_SUBJECT => {
            return Err(text(
                "subject 超过 120 字符",
                "subject is longer than 120 characters",
            ))
        }
        Some(subject) if !subject.trim().is_empty() => Some(subject.to_owned()),
        _ => None,
    };
    let mut hits = Vec::new();
    let redacted = policy::redact(body_text, true);
    hits.extend(redacted.hits);
    let artifacts = match params.get("artifacts") {
        None | Some(Value::Null) => Vec::new(),
        Some(value) => {
            let items = value
                .as_array()
                .ok_or_else(|| text("artifacts 必须是数组", "artifacts must be an array"))?;
            if items.len() > MAX_ARTIFACTS {
                return Err(text(
                    "artifacts 最多 16 项",
                    "artifacts takes at most 16 items",
                ));
            }
            let mut out = Vec::new();
            for item in items {
                let kind = item["kind"].as_str().unwrap_or_default();
                if !matches!(kind, "file" | "session" | "url" | "commit") {
                    return Err(text(
                        "artifact 的 kind 只能是 file、session、url 或 commit",
                        "An artifact's kind is file, session, url or commit",
                    ));
                }
                let value = item["value"]
                    .as_str()
                    .filter(|value| !value.is_empty() && value.len() <= 512)
                    .ok_or_else(|| {
                        text(
                            "artifact 的 value 必须在 512 字符以内",
                            "An artifact's value must be 1 to 512 characters",
                        )
                    })?;
                // A session id or a commit is long and mixed on purpose; only a
                // URL is scanned for high entropy too.
                let redacted = policy::redact(value, kind == "url");
                hits.extend(redacted.hits);
                let mut artifact = json!({"kind":kind,"value":redacted.text});
                if let Some(note) = item["note"].as_str().filter(|note| !note.is_empty()) {
                    if note.chars().count() > 200 {
                        return Err(text(
                            "artifact 的 note 超过 200 字符",
                            "An artifact's note is longer than 200 characters",
                        ));
                    }
                    artifact["note"] = json!(note);
                }
                out.push(artifact);
            }
            out
        }
    };
    let mut constraints = Vec::new();
    if let Some(value) = params.get("constraints").filter(|value| !value.is_null()) {
        let items = value
            .as_array()
            .ok_or_else(|| text("constraints 必须是数组", "constraints must be an array"))?;
        if items.len() > MAX_CONSTRAINTS {
            return Err(text(
                "constraints 最多 8 条",
                "constraints takes at most 8 items",
            ));
        }
        for item in items {
            let item = item.as_str().filter(|item| item.chars().count() <= 200);
            constraints.push(json!(item.ok_or_else(|| text(
                "constraint 必须是 200 字符以内的文本",
                "A constraint must be text of at most 200 characters"
            ))?));
        }
    }
    let mut body = serde_json::Map::new();
    if let Some(subject) = subject {
        body.insert("subject".into(), json!(subject));
    }
    body.insert("text".into(), json!(redacted.text));
    if !artifacts.is_empty() {
        body.insert("artifacts".into(), json!(artifacts));
    }
    if !constraints.is_empty() {
        body.insert("constraints".into(), json!(constraints));
    }
    let body = Value::Object(body);
    if body.to_string().len() > MAX_BODY_BYTES {
        return Err(text(
            "消息正文超过 16 KB",
            "The message body is larger than 16 KB",
        ));
    }
    Ok((body, hits))
}

/// A handoff names the session it came from, and the ledger must list it: a
/// reference nobody can read is refused, not delivered.
fn check_handoff(db: &Connection, body: &Value) -> Result<(), String> {
    let sessions = body["artifacts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|artifact| artifact["kind"] == "session")
        .filter_map(|artifact| artifact["value"].as_str())
        .collect::<Vec<_>>();
    if sessions.is_empty() {
        return Err(text(
            "交接必须用 session 产物引用来源会话",
            "A handoff must reference its source session with a session artifact",
        ));
    }
    for value in sessions {
        let (agent, session) = value.split_once('/').ok_or_else(|| {
            text(
                "session 产物要写成 <agent>/<sessionId>",
                "A session artifact is written <agent>/<sessionId>",
            )
        })?;
        if !valid_name(agent, 64) || session.is_empty() {
            return Err(text(
                "session 产物要写成 <agent>/<sessionId>",
                "A session artifact is written <agent>/<sessionId>",
            ));
        }
        if !store::session_exists(db, agent, session).map_err(|error| error.to_string())? {
            return Err(format!(
                "The handoff's source session {value} is not in the ledger and cannot be read"
            ));
        }
    }
    Ok(())
}

fn targets(
    ledger: &Ledger<'_>,
    from: &Participant,
    selector: &Selector,
) -> Result<Vec<Target>, String> {
    Ok(match selector {
        Selector::User => vec![Target {
            kind: "user",
            value: "user".into(),
            agent: None,
            session: None,
            channel: None,
        }],
        Selector::Session(agent, session) => vec![Target {
            kind: "session",
            value: session.clone(),
            agent: Some(agent.clone()),
            session: Some(session.clone()),
            channel: None,
        }],
        Selector::Agent(agent) => vec![Target {
            kind: "agent",
            value: agent.clone(),
            agent: Some(agent.clone()),
            session: None,
            channel: None,
        }],
        Selector::Channel(name) => {
            let agents = ledger.channels.get(name).ok_or_else(|| {
                format!("The channel {name} is not configured in Agent HUD's settings")
            })?;
            agents
                .iter()
                .filter(|agent| **agent != from.agent)
                .map(|agent| Target {
                    kind: "channel",
                    value: agent.clone(),
                    agent: Some(agent.clone()),
                    session: None,
                    channel: Some(name.clone()),
                })
                .collect()
        }
        Selector::Broadcast => ledger
            .agents
            .iter()
            .filter(|agent| **agent != from.agent)
            .map(|agent| Target {
                kind: "broadcast",
                value: agent.clone(),
                agent: Some(agent.clone()),
                session: None,
                channel: None,
            })
            .collect(),
        Selector::Parent | Selector::Children => {
            let session = from.session.clone().ok_or_else(|| {
                text(
                    "调用者没有会话，无法沿父子关系寻址",
                    "The caller has no session, so parent and children cannot be addressed",
                )
            })?;
            if *selector == Selector::Parent {
                let parent = store::parent_of(ledger.db, &from.agent, &session)
                    .map_err(|error| error.to_string())?
                    .ok_or_else(|| {
                        text(
                            "这个会话在账本里没有父会话",
                            "This session has no parent session in the ledger",
                        )
                    })?;
                vec![Target {
                    kind: "session",
                    value: parent.clone(),
                    agent: Some(from.agent.clone()),
                    session: Some(parent),
                    channel: None,
                }]
            } else {
                let children = store::children_of(ledger.db, &from.agent, &session)
                    .map_err(|error| error.to_string())?;
                if children.is_empty() {
                    return Err(text(
                        "这个会话在账本里没有子会话",
                        "This session has no child sessions in the ledger",
                    ));
                }
                children
                    .into_iter()
                    .map(|child| Target {
                        kind: "session",
                        value: child.clone(),
                        agent: Some(from.agent.clone()),
                        session: Some(child),
                        channel: None,
                    })
                    .collect()
            }
        }
    })
}

fn recipients_of(db: &Connection, id: &str) -> Result<Vec<(String, String)>, String> {
    let mut statement = db
        .prepare(
            "SELECT to_agent,state FROM agent_message_recipient
             WHERE message_id=?1 AND to_agent IS NOT NULL",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

fn body_of(stored: &str) -> Value {
    serde_json::from_str(stored).unwrap_or_else(|_| json!({}))
}

impl AgentHudCore {
    fn require_messages(&self) -> Result<(), String> {
        if self.settings["agentMessages"] == true {
            return Ok(());
        }
        Err(text(
            "Agent 消息总开关已关闭。请在 Agent HUD 设置 → 智能体工具中打开“Agent 消息”，再使用消息工具。",
            "Agent messages are off. Turn on \"Agent messages\" in Agent HUD's Settings under Agent tools, then use the message tools.",
        ))
    }

    fn message_database(&self) -> Result<&Connection, String> {
        self.database
            .as_ref()
            .ok_or_else(|| text("消息账本暂不可用", "The message ledger is unavailable"))
    }

    fn message_agents(&self) -> Vec<String> {
        agent_hud_agents::ALL
            .iter()
            .filter(|agent| self.enabled.get(agent.id).copied().unwrap_or(true))
            .map(|agent| agent.id.to_owned())
            .collect()
    }

    fn message_channel_settings(&self) -> HashMap<String, Vec<String>> {
        self.settings["agentMessageChannels"]
            .as_object()
            .map(|channels| {
                channels
                    .iter()
                    .map(|(name, agents)| {
                        let agents = agents
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .map(str::to_owned)
                            .collect();
                        (name.clone(), agents)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn message_viewer(params: &Value) -> Result<Participant, String> {
        Participant::caller(params)
    }

    pub(crate) fn message_send(&self, params: Value) -> Result<Value, String> {
        self.require_messages()?;
        let from = Participant::caller(&params)?;
        let agents = self.message_agents();
        let channels = self.message_channel_settings();
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &agents,
            channels: &channels,
            broadcast: self.settings["agentMessagesBroadcast"] == true,
            paused: self.settings["agentMessagesPaused"] == true,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.send(&ledger, &from, &params)
    }

    pub(crate) fn message_inbox(&self, params: Value) -> Result<Value, String> {
        self.require_messages()?;
        let viewer = Self::message_viewer(&params)?;
        let agents = self.message_agents();
        let channels = self.message_channel_settings();
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &agents,
            channels: &channels,
            broadcast: self.settings["agentMessagesBroadcast"] == true,
            paused: self.settings["agentMessagesPaused"] == true,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.inbox(&ledger, &viewer, &params)
    }

    pub(crate) fn message_claim(&self, params: Value) -> Result<Value, String> {
        self.require_messages()?;
        let viewer = Self::message_viewer(&params)?;
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &[],
            channels: &HashMap::new(),
            broadcast: false,
            paused: false,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.claim(&ledger, &viewer, &params)
    }

    pub(crate) fn message_ack(&self, params: Value) -> Result<Value, String> {
        self.require_messages()?;
        let viewer = Self::message_viewer(&params)?;
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &[],
            channels: &HashMap::new(),
            broadcast: false,
            paused: false,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.ack(&ledger, &viewer, &params)
    }

    pub(crate) fn message_reply(&self, params: Value) -> Result<Value, String> {
        self.require_messages()?;
        let viewer = Self::message_viewer(&params)?;
        let agents = self.message_agents();
        let channels = self.message_channel_settings();
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &agents,
            channels: &channels,
            broadcast: self.settings["agentMessagesBroadcast"] == true,
            paused: self.settings["agentMessagesPaused"] == true,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.reply(&ledger, &viewer, &params)
    }

    pub(crate) fn message_thread(&self, params: Value) -> Result<Value, String> {
        self.require_messages()?;
        let viewer = Self::message_viewer(&params)?;
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &[],
            channels: &HashMap::new(),
            broadcast: false,
            paused: false,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.thread(&ledger, Some(&viewer), &params)
    }

    pub(crate) fn message_channels(&self, params: Value) -> Result<Value, String> {
        let _ = params;
        self.require_messages()?;
        let agents = self.message_agents();
        let channels = self.message_channel_settings();
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &agents,
            channels: &channels,
            broadcast: self.settings["agentMessagesBroadcast"] == true,
            paused: self.settings["agentMessagesPaused"] == true,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.channels(&ledger)
    }

    /// The person's page, and the actions they take on held messages. These
    /// are not agent tools, so they answer while the agent switch is off.
    pub(crate) fn message_page(&self, params: Value) -> Result<Value, String> {
        let agents = self.message_agents();
        let channels = self.message_channel_settings();
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &agents,
            channels: &channels,
            broadcast: self.settings["agentMessagesBroadcast"] == true,
            paused: self.settings["agentMessagesPaused"] == true,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.page(&ledger, &params)
    }

    pub(crate) fn message_action(&mut self, params: Value) -> Result<Value, String> {
        let action = params["action"].as_str().unwrap_or_default();
        if matches!(action, "pause" | "resume") {
            self.apply_setting("agentMessagesPaused", &Value::Bool(action == "pause"))?;
            return Ok(json!({"paused":action == "pause"}));
        }
        let agents = self.message_agents();
        let channels = self.message_channel_settings();
        let ledger = Ledger {
            db: self.message_database()?,
            agents: &agents,
            channels: &channels,
            broadcast: self.settings["agentMessagesBroadcast"] == true,
            paused: self.settings["agentMessagesPaused"] == true,
            now: Utc::now().timestamp_millis(),
        };
        self.messages.action(&ledger, &params)
    }

    pub(crate) fn messages_section(&self, db: Option<&Connection>) -> Value {
        let paused = self.settings["agentMessagesPaused"] == true;
        let enabled = self.settings["agentMessages"] == true;
        match db {
            Some(db) => self.messages.snapshot(db, paused, enabled),
            None => json!({"revision":0,"unread":0,"userUnread":0,"held":0,"byAgent":{},
                "latest":[],"paused":paused}),
        }
    }
}
