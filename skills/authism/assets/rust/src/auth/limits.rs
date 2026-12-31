//! Limits on guessing, on sending mail and on hashing, counted in the database before the work is done.

use sqlx::{AnyConnection, AnyPool};

use super::{db::now, refusal::Refusal};

const MINUTE: i64 = 60;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

/// `email` is `None` when what was typed isn't one: that counts against the address only. Stops at the
/// first that is full, so that one blocked guesser can't fill the wider ones.
pub async fn count_sign_in(db: &AnyPool, address: &str, email: Option<&str>) -> Result<(), Refusal> {
    let mut db = db.acquire().await?;
    let by_address = format!("sign_in_address:{address}");
    // A blocked address must not leave a row behind for every new email it tries.
    stop_if_full(&mut db, &by_address, 100).await?;
    if let Some(email) = email {
        count(&mut db, &sign_in_key(email, address), 5, 15 * MINUTE).await?;
    }
    count(&mut db, &by_address, 100, 15 * MINUTE).await?;
    if let Some(email) = email {
        count(&mut db, &sign_in_email_key(email), 100, DAY).await?;
    }
    Ok(())
}

/// A try at a code, with the hash of what the browser that asked got. Past the five it is just another wrong one.
pub async fn count_code(db: &AnyPool, address: &str, browser_hash: &str) -> Result<(), Refusal> {
    let mut db = db.acquire().await?;
    let by_address = format!("sign_in_address:{address}");
    stop_if_full(&mut db, &by_address, 100).await?;
    let tries = count(&mut db, &format!("code:{browser_hash}"), 5, 10 * MINUTE).await;
    count(&mut db, &by_address, 100, 15 * MINUTE).await?;
    tries.map_err(|refusal| if matches!(refusal, Refusal::TooManyRequests(_)) { Refusal::InvalidCode } else { refusal })
}

/// Asking for a code. Counted openly: every address gets one, so it tells nobody who has an account. By who
/// asks as well, so that one stranger can't use up the owner's.
pub async fn count_code_mail(db: &AnyPool, address: &str, email: &str) -> Result<(), Refusal> {
    count_asker(db, address).await?;
    let mut db = db.acquire().await?;
    count(&mut db, &code_mail_key(email, address), 5, HOUR).await?;
    count(&mut db, &format!("mail:sign_in:{email}"), 10, HOUR).await
}

pub async fn count_sign_up(db: &AnyPool, address: &str) -> Result<(), Refusal> {
    count(&mut *db.acquire().await?, &format!("sign_up_address:{address}"), 20, HOUR).await
}

/// Whoever asks for a mail, wherever it goes.
pub async fn count_asker(db: &AnyPool, address: &str) -> Result<(), Refusal> {
    count(&mut *db.acquire().await?, &format!("mail_address:{address}"), 20, HOUR).await
}

/// The user is part of the key: otherwise anyone with an account could keep others from adding theirs.
pub async fn count_change(db: &AnyPool, user_id: &str, email: &str) -> Result<(), Refusal> {
    count(&mut *db.acquire().await?, &format!("mail:change_email:{user_id}:{email}"), 5, HOUR).await
}

/// Whether one more mail of this kind may go to this inbox. Ask only when it would really go out: counted
/// any earlier, a stranger could use up mails that nobody gets, and the owner would get no link.
pub async fn has_room(db: &mut AnyConnection, kind: &str, email: &str) -> Result<bool, Refusal> {
    match count(db, &format!("mail:{kind}:{email}"), 5, HOUR).await {
        Err(Refusal::TooManyRequests(_)) => Ok(false),
        other => other.map(|()| true),
    }
}

/// Hashing is slow on purpose, so it is counted. `who` is a user's id or the hash of a link: nobody else
/// can fill it up.
pub async fn count_password(db: &AnyPool, who: &str) -> Result<(), Refusal> {
    count(&mut *db.acquire().await?, &format!("set_password:{who}"), 10, HOUR).await
}

pub async fn count_start(db: &AnyPool, address: &str) -> Result<(), Refusal> {
    count(&mut *db.acquire().await?, &format!("start_address:{address}"), 60, 15 * MINUTE).await
}

pub async fn count_organization(db: &AnyPool, user_id: &str) -> Result<(), Refusal> {
    count(&mut *db.acquire().await?, &format!("organization:{user_id}"), 20, DAY).await
}

/// By who invites, not by the organization: anyone can make another one.
pub async fn count_invitation(db: &AnyPool, user_id: &str, address: &str, email: &str) -> Result<(), Refusal> {
    let mut db = db.acquire().await?;
    count(&mut db, &format!("mail:invitation:{user_id}:{email}"), 5, HOUR).await?;
    count(&mut db, &format!("invite:{user_id}"), 50, DAY).await?;
    count(&mut db, &format!("invite_address:{address}"), 100, DAY).await
}

/// After a correct code. The count for the inbox from everywhere stays.
pub async fn forgive_code(db: &AnyPool, address: &str, email: &str) {
    forget(db, &code_mail_key(email, address)).await;
}

/// After a correct password. The count for the account from everywhere stays: otherwise the owner
/// signing in would hand a guesser a new hundred.
pub async fn forgive_sign_in(db: &AnyPool, address: &str, email: &str) {
    forget(db, &sign_in_key(email, address)).await;
}

/// After a finished reset the old guesses are worth nothing, and the other links are gone.
pub async fn forgive_reset(db: &AnyPool, address: &str, email: &str) {
    forget(db, &sign_in_key(email, address)).await;
    forget(db, &sign_in_email_key(email)).await;
    forget(db, &format!("mail:reset_password:{email}")).await;
}

fn sign_in_key(email: &str, address: &str) -> String {
    format!("sign_in:{email}:{address}")
}

fn code_mail_key(email: &str, address: &str) -> String {
    format!("mail:sign_in:{email}:{address}")
}

fn sign_in_email_key(email: &str) -> String {
    format!("sign_in_email:{email}")
}

/// Looks first, so that a full limit costs no write. Then adds one and reads the result in a single
/// statement: the look alone would let many through at the same moment.
async fn count(db: &mut AnyConnection, key: &str, most: i64, seconds: i64) -> Result<(), Refusal> {
    stop_if_full(db, key, most).await?;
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

async fn stop_if_full(db: &mut AnyConnection, key: &str, most: i64) -> Result<(), Refusal> {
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
