//! The rules for what people type: emails, passwords, names, and paths to come back to.

use std::{collections::HashSet, sync::LazyLock};

use url::Url;

use super::refusal::Refusal;

static COMMON: LazyLock<HashSet<&str>> = LazyLock::new(|| include_str!("common-passwords.txt").lines().collect());

/// The address as it is stored, or `None` when it isn't one.
///
/// Only ASCII: Unicode case rules turn some look-alikes into ordinary letters, and a reset would
/// then go to someone else.
pub fn email(typed: &str) -> Option<String> {
    let email = typed.trim().to_ascii_lowercase();
    let (name, domain) = email.split_once('@')?;
    let fine = email.len() <= 254
        && email.bytes().all(|b| b.is_ascii_graphic() && !br#""<>,;:\()"#.contains(&b))
        && !name.is_empty()
        && domain.contains('.')
        && !domain.contains('@')
        && !domain.starts_with('.')
        && !domain.ends_with('.');
    fine.then_some(email)
}

/// Refuses a password that is too easy to guess for the account with this email.
pub fn check_password(password: &str, email: &str) -> Result<(), Refusal> {
    let lower = password.to_lowercase();
    let why = if password.chars().count() < 8 {
        "Use 8 characters or more."
    } else if password.len() > 1024 {
        "That password is too long."
    } else if password.chars().collect::<HashSet<_>>().len() < 5 {
        "Use more different characters."
    } else if lower == email || Some(lower.as_str()) == email.split('@').next() {
        "Don't use your email as your password."
    } else if COMMON.contains(lower.as_str()) {
        "Too many people use that password. Pick another one."
    } else {
        return Ok(());
    };
    Err(Refusal::WeakPassword(why))
}

/// A name someone typed. Leaving it out is fine.
pub fn name(typed: Option<&str>) -> Result<Option<String>, Refusal> {
    let Some(name) = typed.map(str::trim) else { return Ok(None) };
    if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return Err(Refusal::InvalidRequest);
    }
    Ok(Some(name.to_owned()))
}

/// A name from a provider: made to fit instead of refused.
pub fn provider_name(given: &str) -> Option<String> {
    let clean: String = given.chars().filter(|c| !c.is_control()).collect();
    let cut: String = clean.trim().chars().take(100).collect();
    let name = cut.trim_end();
    (!name.is_empty()).then(|| name.to_owned())
}

/// A picture's address, when it is safe to put in an `<img>`.
pub fn picture(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    let fine =
        address.len() <= 2048 && url.scheme() == "https" && url.username().is_empty() && url.password().is_none();
    fine.then(|| url.into())
}

/// Whether it could be an id of ours, from a path. PostgreSQL can't even look for a NUL.
pub fn is_id(text: &str) -> bool {
    (1..=64).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// Whether a path stays in this app. `//evil.example` and `/\evil.example` don't.
pub fn is_own_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && path.len() <= 512
        && path.bytes().all(|b| matches!(b, b'!'..=b'~') && b != b'\\')
}
