//! The links sent by email. Each works once, for one purpose, for a short time.

use sqlx::{AnyConnection, AnyPool, FromRow};

use super::{
    db::{self, Db, now},
    limits,
    refusal::Refusal,
    secrets,
};

#[derive(Clone, Copy)]
pub enum Purpose {
    SignUp,
    ResetPassword,
    ChangeEmail,
    /// A code, not a link: `routes_codes.rs`.
    SignIn,
}

impl Purpose {
    pub fn as_str(self) -> &'static str {
        match self {
            Purpose::SignUp => "sign_up",
            Purpose::ResetPassword => "reset_password",
            Purpose::ChangeEmail => "change_email",
            Purpose::SignIn => "sign_in",
        }
    }

    fn seconds(self) -> i64 {
        match self {
            Purpose::SignUp => 24 * 60 * 60,
            Purpose::ResetPassword | Purpose::ChangeEmail => 60 * 60,
            Purpose::SignIn => 10 * 60,
        }
    }
}

#[derive(FromRow)]
pub struct Link {
    pub token_hash: String,
    pub purpose: String,
    pub email: String,
    pub user_id: Option<String>,
}

/// A link for a mail that has a limit, or `None` when this inbox got enough of them. Both are saved, or
/// neither is: whoever is counted has a link that works.
pub async fn create_counted(
    db: &Db,
    purpose: Purpose,
    email: &str,
    user_id: Option<&str>,
) -> Result<Option<String>, Refusal> {
    let mut tx = db.begin().await?;
    // Deleted a moment ago? Then it is a link of a deleted account. Whoever is in the account could
    // otherwise stop the owner's link that way.
    let user = match user_id {
        Some(id) => db::lock_user(&mut tx, id).await?,
        None => None,
    };
    if !limits::has_room(&mut tx, purpose.as_str(), email).await? {
        return Ok(None);
    }
    let token = create(&mut tx, purpose, email, user.map(|user| user.id).as_deref()).await?;
    tx.commit().await?;
    Ok(Some(token))
}

/// Makes a token, stores its hash, and returns the token for the mail.
pub async fn create(
    db: &mut AnyConnection,
    purpose: Purpose,
    email: &str,
    user_id: Option<&str>,
) -> Result<String, sqlx::Error> {
    let token = secrets::new_secret();
    save(db, &secrets::hash(&token), purpose, email, user_id).await?;
    Ok(token)
}

pub async fn save(
    db: &mut AnyConnection,
    token_hash: &str,
    purpose: Purpose,
    email: &str,
    user_id: Option<&str>,
) -> Result<(), sqlx::Error> {
    let now = now();
    sqlx::query(
        "INSERT INTO auth_token (token_hash, purpose, email, user_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(token_hash)
    .bind(purpose.as_str())
    .bind(email)
    .bind(user_id)
    .bind(now)
    .bind(now + purpose.seconds())
    .execute(db)
    .await?;
    Ok(())
}

/// Looks at a link of any purpose without using it up. Not at the codes in the same table, and not at a reset
/// that opens nothing any more. The address must still be the account's: a link to an old inbox opens nothing.
/// While nobody has shown that inbox, any account that has it will do: whoever was in the one before may have
/// made this one.
pub async fn look(db: &AnyPool, token: &str) -> Result<Link, Refusal> {
    sqlx::query_as(
        "SELECT token_hash, purpose, email, user_id FROM auth_token
         WHERE token_hash = $1 AND expires_at > $2 AND (purpose IN ('sign_up', 'change_email')
           OR purpose = 'reset_password' AND EXISTS (
             SELECT 1 FROM auth_user
             WHERE auth_user.email = auth_token.email AND (auth_user.id = auth_token.user_id OR from_mail = 0)))",
    )
    .bind(secrets::hash(token))
    .bind(now())
    .fetch_optional(db)
    .await?
    .ok_or(Refusal::InvalidToken)
}

pub async fn look_for(db: &AnyPool, token: &str, purpose: Purpose) -> Result<Link, Refusal> {
    look(db, token).await.and_then(
        |link| {
            if link.purpose == purpose.as_str() { Ok(link) } else { Err(Refusal::InvalidToken) }
        },
    )
}

/// One statement decides: two requests with the same link at the same moment can't both get a row back.
/// `false`: it was used, or it is too old.
pub async fn use_up(db: &mut AnyConnection, token_hash: &str) -> Result<bool, sqlx::Error> {
    let used: Option<String> =
        sqlx::query_scalar("DELETE FROM auth_token WHERE token_hash = $1 AND expires_at > $2 RETURNING token_hash")
            .bind(token_hash)
            .bind(now())
            .fetch_optional(db)
            .await?;
    Ok(used.is_some())
}

pub async fn delete_sign_ups(db: &mut AnyConnection, email: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_token WHERE purpose = 'sign_up' AND email = $1").bind(email).execute(db).await?;
    Ok(())
}

/// After a reset: the other resets to the address that was just shown, and the codes sent there. Not the
/// resets to an address the account has left: they are for whoever has that inbox.
pub async fn delete_shown(db: &mut AnyConnection, user_id: &str, email: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_token WHERE email = $1 AND (user_id = $2 OR purpose = 'sign_in')")
        .bind(email)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Ends the links to a new email, and codes on their way to an app. Never the resets: only a finished one ends
/// those. They are how the owner of the inbox gets in, whoever else is in the account now.
pub async fn delete_all_but_resets(db: &mut AnyConnection, user_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_token WHERE user_id = $1 AND purpose <> 'reset_password'")
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}
