//! Limits on guessing and on sending mail, counted in the database before the work is done.

use sqlx::AnyPool;

use super::{db::now, links::Purpose, refusal::Refusal};

const MINUTE: i64 = 60;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

/// `email` is `None` when what was typed isn't one: that counts against the address only.
pub async fn count_sign_in(db: &AnyPool, address: &str, email: Option<&str>) -> Result<(), Refusal> {
    let by_address = format!("sign_in_address:{address}");
    // A blocked address must not leave a row behind for every new email it tries.
    stop_if_full(db, &by_address, 100).await?;
    if let Some(email) = email {
        count(db, &sign_in_key(email, address), 5, 15 * MINUTE).await?;
    }
    count(db, &by_address, 100, 15 * MINUTE).await?;
    if let Some(email) = email {
        count(db, &sign_in_email_key(email), 100, DAY).await?;
    }
    Ok(())
}

pub async fn count_sign_up(db: &AnyPool, address: &str) -> Result<(), Refusal> {
    count(db, &format!("sign_up_address:{address}"), 20, HOUR).await
}

pub async fn count_mail(db: &AnyPool, address: &str, purpose: Purpose, email: &str) -> Result<(), Refusal> {
    count(db, &format!("mail_address:{address}"), 20, HOUR).await?;
    count_mail_to(db, purpose, email).await
}

/// Only the inbox, for a mail that comes out of a request that was counted already.
pub async fn count_mail_to(db: &AnyPool, purpose: Purpose, email: &str) -> Result<(), Refusal> {
    count(db, &format!("mail:{}:{email}", purpose.as_str()), 5, HOUR).await
}

pub async fn count_start(db: &AnyPool, address: &str) -> Result<(), Refusal> {
    count(db, &format!("start_address:{address}"), 60, 15 * MINUTE).await
}

/// After a correct password. The count for the account from everywhere stays: otherwise the owner
/// signing in would hand a guesser a new hundred.
pub async fn forgive_sign_in(db: &AnyPool, address: &str, email: &str) {
    forget(db, &sign_in_key(email, address)).await;
}

/// After a finished reset the old guesses are worth nothing.
pub async fn forgive_reset(db: &AnyPool, address: &str, email: &str) {
    forget(db, &sign_in_key(email, address)).await;
    forget(db, &sign_in_email_key(email)).await;
}

fn sign_in_key(email: &str, address: &str) -> String {
    format!("sign_in:{email}:{address}")
}

fn sign_in_email_key(email: &str) -> String {
    format!("sign_in_email:{email}")
}

/// Adds one and reads the result in a single statement, so many at once can't all see a low count.
async fn count(db: &AnyPool, key: &str, most: i64, seconds: i64) -> Result<(), Refusal> {
    let now = now();
    let (count, resets_at): (i64, i64) = sqlx::query_as(
        "INSERT INTO auth_limit (key, count, resets_at) VALUES ($1, 1, $2)
         ON CONFLICT (key) DO UPDATE SET
           count = CASE WHEN auth_limit.resets_at <= $3 THEN 1 ELSE auth_limit.count + 1 END,
           resets_at = CASE WHEN auth_limit.resets_at <= $3 THEN $2 ELSE auth_limit.resets_at END
         RETURNING count, resets_at",
    )
    .bind(key)
    .bind(now + seconds)
    .bind(now)
    .fetch_one(db)
    .await?;
    if count > most { Err(Refusal::TooManyRequests(resets_at - now)) } else { Ok(()) }
}

async fn stop_if_full(db: &AnyPool, key: &str, most: i64) -> Result<(), Refusal> {
    let now = now();
    let full: Option<i64> =
        sqlx::query_scalar("SELECT resets_at FROM auth_limit WHERE key = $1 AND resets_at > $2 AND count >= $3")
            .bind(key)
            .bind(now)
            .bind(most)
            .fetch_optional(db)
            .await?;
    full.map_or(Ok(()), |resets_at| Err(Refusal::TooManyRequests(resets_at - now)))
}

/// The sign-in or the reset is done by now, so a failure only goes to the log.
async fn forget(db: &AnyPool, key: &str) {
    if let Err(error) = sqlx::query("DELETE FROM auth_limit WHERE key = $1").bind(key).execute(db).await {
        Refusal::from(error).log();
    }
}
