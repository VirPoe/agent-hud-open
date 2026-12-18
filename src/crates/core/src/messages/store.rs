//! The message tables of `ingestion.sqlite`. Every function takes the ledger's
//! one `Connection`; nothing here opens a database of its own.
use rusqlite::{params, Connection, OptionalExtension};

/// A message as `agent_message` stores it.
pub(super) struct NewMessage {
    pub id: String,
    pub thread_id: String,
    pub reply_to: Option<String>,
    pub kind: String,
    pub from_agent: String,
    pub from_session: Option<String>,
    pub from_turn: Option<String>,
    pub created_by: String,
    pub body: String,
    pub digest: String,
    pub dedupe_key: Option<String>,
    pub created_at_ms: i64,
    pub expires_at_ms: Option<i64>,
    pub reply_by_ms: Option<i64>,
    pub state: String,
    pub policy: String,
}

/// The parts of a stored message a rule or a reply reads back.
pub(super) struct MessageRow {
    pub thread_id: String,
    pub kind: String,
    pub from_agent: String,
    pub from_session: Option<String>,
    pub body: String,
}

pub(super) fn insert_message(db: &Connection, message: &NewMessage) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO agent_message(id,thread_id,reply_to,kind,from_agent,from_session,from_turn,
            created_by,body,digest,dedupe_key,created_at_ms,expires_at_ms,reply_by_ms,state,policy)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
        params![
            message.id,
            message.thread_id,
            message.reply_to,
            message.kind,
            message.from_agent,
            message.from_session,
            message.from_turn,
            message.created_by,
            message.body,
            message.digest,
            message.dedupe_key,
            message.created_at_ms,
            message.expires_at_ms,
            message.reply_by_ms,
            message.state,
            message.policy,
        ],
    )?;
    Ok(())
}

pub(super) fn insert_recipient(
    db: &Connection,
    message_id: &str,
    to_kind: &str,
    to_value: &str,
    to_agent: Option<&str>,
    to_session: Option<&str>,
    state: &str,
    reason: Option<&str>,
    now: i64,
) -> rusqlite::Result<()> {
    let delivered_at = (state == super::DELIVERED).then_some(now);
    db.execute(
        "INSERT INTO agent_message_recipient(message_id,to_kind,to_value,to_agent,to_session,
            state,delivered_at_ms,reason)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            message_id,
            to_kind,
            to_value,
            to_agent,
            to_session,
            state,
            delivered_at,
            reason,
        ],
    )?;
    Ok(())
}

/// The first message a sender already wrote under `dedupe_key`, if any.
pub(super) fn find_dedupe(
    db: &Connection,
    from_agent: &str,
    from_session: Option<&str>,
    dedupe_key: &str,
) -> rusqlite::Result<Option<(String, String, String, Option<i64>)>> {
    db.query_row(
        "SELECT id,thread_id,state,expires_at_ms FROM agent_message
         WHERE from_agent=?1 AND coalesce(from_session,'')=?2 AND dedupe_key=?3",
        params![from_agent, from_session.unwrap_or(""), dedupe_key],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .optional()
}

pub(super) fn message(db: &Connection, id: &str) -> rusqlite::Result<Option<MessageRow>> {
    db.query_row(
        "SELECT thread_id,kind,from_agent,from_session,body
         FROM agent_message WHERE id=?1",
        [id],
        |row| {
            Ok(MessageRow {
                thread_id: row.get(0)?,
                kind: row.get(1)?,
                from_agent: row.get(2)?,
                from_session: row.get(3)?,
                body: row.get(4)?,
            })
        },
    )
    .optional()
}

/// One recipient row of `message_id` visible to this agent and session: its
/// key, state and claim. A row addressed to the person is never an agent's.
pub(super) fn recipient_state(
    db: &Connection,
    message_id: &str,
    to_agent: &str,
    to_session: Option<&str>,
) -> rusqlite::Result<Option<(String, String, String, Option<String>, Option<i64>)>> {
    db.query_row(
        "SELECT to_kind,to_value,state,claimed_by,claimed_at_ms FROM agent_message_recipient
         WHERE message_id=?1 AND to_agent=?2 AND to_kind<>'user'
           AND (to_session IS NULL OR to_session=?3)
         ORDER BY to_session IS NOT NULL DESC LIMIT 1",
        params![message_id, to_agent, to_session.unwrap_or("")],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        },
    )
    .optional()
}

pub(super) fn permission(
    db: &Connection,
    from_agent: &str,
    to_agent: &str,
) -> rusqlite::Result<String> {
    Ok(db
        .query_row(
            "SELECT policy FROM agent_message_permission WHERE from_agent=?1 AND to_agent=?2",
            params![from_agent, to_agent],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .unwrap_or_else(|| "ask".into()))
}

pub(super) fn set_permission(
    db: &Connection,
    from_agent: &str,
    to_agent: &str,
    policy: &str,
    now: i64,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO agent_message_permission(from_agent,to_agent,policy,updated_at_ms)
         VALUES(?1,?2,?3,?4)
         ON CONFLICT(from_agent,to_agent) DO UPDATE SET policy=excluded.policy,
            updated_at_ms=excluded.updated_at_ms",
        params![from_agent, to_agent, policy, now],
    )?;
    Ok(())
}

pub(super) fn remove_permission(
    db: &Connection,
    from_agent: &str,
    to_agent: &str,
) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM agent_message_permission WHERE from_agent=?1 AND to_agent=?2",
        params![from_agent, to_agent],
    )?;
    Ok(())
}

/// Whether this pair has exchanged a message that was not denied, so that a
/// later send is no longer a first contact.
pub(super) fn pair_has_history(
    db: &Connection,
    from_agent: &str,
    to_agent: &str,
) -> rusqlite::Result<bool> {
    let found: Option<i64> = db
        .query_row(
            "SELECT 1 FROM agent_message m
             JOIN agent_message_recipient r ON r.message_id=m.id
             WHERE m.from_agent=?1 AND r.to_agent=?2 AND r.state<>'rejected' LIMIT 1",
            params![from_agent, to_agent],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

/// Whether the ledger lists this session, so a handoff may point at it.
pub(super) fn session_exists(
    db: &Connection,
    agent: &str,
    session: &str,
) -> rusqlite::Result<bool> {
    let found: Option<i64> = db
        .query_row(
            "SELECT 1 FROM session_mapping WHERE source=?1 AND session_id=?2 LIMIT 1",
            params![agent, session],
            |row| row.get(0),
        )
        .optional()?;
    Ok(found.is_some())
}

pub(super) fn parent_of(
    db: &Connection,
    agent: &str,
    session: &str,
) -> rusqlite::Result<Option<String>> {
    db.query_row(
        "SELECT parent_id FROM session_mapping WHERE source=?1 AND session_id=?2",
        params![agent, session],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .map(Option::flatten)
}

pub(super) fn children_of(
    db: &Connection,
    agent: &str,
    session: &str,
) -> rusqlite::Result<Vec<String>> {
    let mut statement =
        db.prepare("SELECT session_id FROM session_mapping WHERE source=?1 AND parent_id=?2")?;
    let rows = statement.query_map(params![agent, session], |row| row.get::<_, String>(0))?;
    Ok(rows.filter_map(Result::ok).collect())
}

pub(super) fn thread_len(db: &Connection, thread_id: &str) -> rusqlite::Result<i64> {
    db.query_row(
        "SELECT count(*) FROM agent_message WHERE thread_id=?1",
        [thread_id],
        |row| row.get(0),
    )
}

/// Writes an audit row. Audit is append-only: nothing here updates or deletes
/// one, and a detail carries counts and digests, never a body.
pub(super) fn audit(
    db: &Connection,
    at_ms: i64,
    actor_kind: &str,
    actor: &str,
    action: &str,
    message_id: Option<&str>,
    detail: &serde_json::Value,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO agent_message_audit(at_ms,actor_kind,actor,action,message_id,detail)
         VALUES(?1,?2,?3,?4,?5,?6)",
        params![
            at_ms,
            actor_kind,
            actor,
            action,
            message_id,
            detail.to_string()
        ],
    )?;
    Ok(())
}

/// Recomputes a message's state from its recipients' states.
pub(super) fn refresh_message_state(db: &Connection, message_id: &str) -> rusqlite::Result<()> {
    let mut statement =
        db.prepare("SELECT state FROM agent_message_recipient WHERE message_id=?1")?;
    let states = statement
        .query_map([message_id], |row| row.get::<_, String>(0))?
        .filter_map(Result::ok)
        .collect::<Vec<_>>();
    let state = super::aggregate(&states);
    db.execute(
        "UPDATE agent_message SET state=?2 WHERE id=?1",
        params![message_id, state],
    )?;
    Ok(())
}

/// Marks one recipient row read, when it is still waiting in the inbox.
pub(super) fn mark_read(
    db: &Connection,
    message_id: &str,
    to_kind: &str,
    to_value: &str,
    now: i64,
) -> rusqlite::Result<bool> {
    let changed = db.execute(
        "UPDATE agent_message_recipient SET state='read', read_at_ms=?4
         WHERE message_id=?1 AND to_kind=?2 AND to_value=?3 AND state='delivered'",
        params![message_id, to_kind, to_value, now],
    )?;
    Ok(changed > 0)
}

pub(super) fn channels(db: &Connection) -> rusqlite::Result<Vec<(String, Vec<String>)>> {
    let mut statement =
        db.prepare("SELECT name,agents FROM agent_message_channel ORDER BY name")?;
    let rows = statement.query_map([], |row| {
        let agents: String = row.get(1)?;
        let agents = serde_json::from_str::<Vec<String>>(&agents).unwrap_or_default();
        Ok((row.get::<_, String>(0)?, agents))
    })?;
    Ok(rows.filter_map(Result::ok).collect())
}

pub(super) fn set_channel(
    db: &Connection,
    name: &str,
    agents: &[String],
    now: i64,
) -> rusqlite::Result<()> {
    let agents = serde_json::to_string(agents).unwrap_or_else(|_| "[]".into());
    db.execute(
        "INSERT INTO agent_message_channel(name,agents,created_at_ms,created_by)
         VALUES(?1,?2,?3,'settings')
         ON CONFLICT(name) DO UPDATE SET agents=excluded.agents",
        params![name, agents, now],
    )?;
    Ok(())
}
