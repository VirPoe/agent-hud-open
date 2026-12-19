//! The rules a message passes before it becomes a ledger fact: deterministic
//! redaction of secrets, content hashes, and the in-process send budget.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;

/// Marker written in place of a secret; the body keeps its shape.
pub(super) const REDACTED: &str = "[redacted";

/// A token that always names a credential, whatever its length.
const PREFIXES: [&str; 6] = ["sk-", "ghp_", "gho_", "AKIA", "xoxb-", "xoxp-"];

/// Field names whose values are secrets in a `.env`-shaped line.
const SECRET_KEYS: [&str; 4] = ["TOKEN", "SECRET", "KEY", "PASSWORD"];

/// The longest token the entropy scan looks at, so a whole paragraph is never
/// one token.
const MAX_WORD: usize = 512;

pub(super) fn sha256_hex(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

/// What was redacted and the text to store instead.
pub(super) struct Redacted {
    pub text: String,
    pub hits: Vec<&'static str>,
}

/// Replaces secrets with `[redacted:<kind>]` deterministically. A `.env`-shaped
/// line keeps its key and loses its value, known prefixes lose the whole token,
/// and a long high-entropy word is replaced too, unless `entropy` is off (a
/// session id or commit hash is long and mixed, but still means something).
pub(super) fn redact(text: &str, entropy: bool) -> Redacted {
    let mut hits = Vec::new();
    let text = scrub_env(text, &mut hits);
    let mut text = scrub_prefixes(&text, &mut hits);
    if entropy {
        text = scrub_entropy(&text, &mut hits);
    }
    Redacted { text, hits }
}

fn scrub_env(text: &str, hits: &mut Vec<&'static str>) -> String {
    let mut lines = Vec::new();
    for line in text.split('\n') {
        let Some(equal) = line.find('=') else {
            lines.push(line.to_owned());
            continue;
        };
        let key = line[..equal].trim();
        let secret = !key.is_empty()
            && key.len() <= 80
            && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && {
                let upper = key.to_ascii_uppercase();
                SECRET_KEYS.iter().any(|needle| upper.contains(needle))
            };
        if secret && !line[equal + 1..].trim().is_empty() {
            hits.push("env");
            lines.push(format!("{}[redacted:env]", &line[..=equal]));
        } else {
            lines.push(line.to_owned());
        }
    }
    lines.join("\n")
}

fn scrub_prefixes(text: &str, hits: &mut Vec<&'static str>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    loop {
        let mut earliest: Option<(usize, &'static str)> = None;
        for prefix in PREFIXES {
            if let Some(at) = rest.find(prefix) {
                if earliest.is_none_or(|(seen, _)| at < seen) {
                    earliest = Some((at, "token"));
                }
            }
        }
        if let Some(at) = rest.find("-----BEGIN") {
            if earliest.is_none_or(|(seen, _)| at < seen) {
                earliest = Some((at, "key"));
            }
        }
        let Some((at, kind)) = earliest else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..at]);
        let after = &rest[at..];
        let end = if after.starts_with("-----BEGIN") {
            // The header only: `-----BEGIN … PRIVATE KEY-----`.
            after
                .find("-----")
                .and_then(|first| {
                    after[first + 5..]
                        .find("-----")
                        .map(|second| first + 5 + second + 5)
                })
                .unwrap_or(after.len())
        } else {
            after
                .char_indices()
                .take_while(|(_, c)| c.is_ascii_alphanumeric() || "-_.".contains(*c))
                .map(|(index, c)| index + c.len_utf8())
                .last()
                .unwrap_or(1)
        };
        out.push_str(&format!("{REDACTED}:{kind}]"));
        hits.push(kind);
        rest = &after[end..];
    }
}

fn scrub_entropy(text: &str, hits: &mut Vec<&'static str>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut start = 0;
    for (index, c) in text.char_indices() {
        if !c.is_whitespace() {
            continue;
        }
        out.push_str(&scrub_word(&text[start..index], hits));
        out.push(c);
        start = index + c.len_utf8();
    }
    out.push_str(&scrub_word(&text[start..], hits));
    out
}

fn scrub_word(word: &str, hits: &mut Vec<&'static str>) -> String {
    if word.len() < 24 || word.len() > MAX_WORD || word.starts_with(REDACTED) {
        return word.to_owned();
    }
    let mut classes = 0;
    let mut seen = [false; 4];
    for c in word.chars() {
        let class = if c.is_ascii_lowercase() {
            0
        } else if c.is_ascii_uppercase() {
            1
        } else if c.is_ascii_digit() {
            2
        } else {
            3
        };
        if !seen[class] {
            seen[class] = true;
            classes += 1;
        }
    }
    if classes < 3 || !seen[2] || !(seen[0] || seen[1]) {
        return word.to_owned();
    }
    hits.push("entropy");
    format!("{REDACTED}:entropy]")
}

/// Drops entries older than the window, so a budget only counts its span.
pub(super) fn prune(window: &mut VecDeque<i64>, now: i64, span: i64) {
    while window.front().is_some_and(|at| *at <= now - span) {
        window.pop_front();
    }
}

/// `Some(seconds)` when the window is full, counting from its oldest entry.
pub(super) fn retry_after(window: &VecDeque<i64>, now: i64, span: i64) -> Option<i64> {
    let oldest = *window.front()?;
    Some(((oldest + span - now).max(0) + 999) / 1000)
}

/// Adds one send to a budget window.
pub(super) fn record(window: &mut VecDeque<i64>, now: i64, span: i64, limit: usize) {
    prune(window, now, span);
    window.push_back(now);
    while window.len() > limit.max(1) * 4 {
        window.pop_front();
    }
}

/// Bounds a free-form JSON value's redaction count for a tool reply.
pub(super) fn redaction_counts(hits: &[&'static str]) -> Value {
    let mut counts = serde_json::Map::new();
    for hit in hits {
        let count = counts.get(*hit).and_then(Value::as_u64).unwrap_or(0) + 1;
        counts.insert((*hit).into(), Value::from(count));
    }
    Value::Object(counts)
}
