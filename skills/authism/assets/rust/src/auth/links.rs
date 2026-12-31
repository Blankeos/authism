//! The links sent by email. Each works once, for one purpose, for a short time.

use sqlx::{AnyConnection, AnyPool, FromRow};

use super::{
    db::{User, now},
    refusal::Refusal,
    secrets,
};

#[derive(Clone, Copy)]
pub enum Purpose {
    SignUp,
    ResetPassword,
    ChangeEmail,
}

impl Purpose {
    pub fn as_str(self) -> &'static str {
        match self {
            Purpose::SignUp => "sign_up",
            Purpose::ResetPassword => "reset_password",
            Purpose::ChangeEmail => "change_email",
        }
    }

    fn seconds(self) -> i64 {
        match self {
            Purpose::SignUp => 24 * 60 * 60,
            Purpose::ResetPassword | Purpose::ChangeEmail => 60 * 60,
        }
    }
}

#[derive(FromRow)]
pub struct Link {
    pub purpose: String,
    pub email: String,
    pub user_id: Option<String>,
}

/// Makes a token, stores its hash, and returns the token for the mail.
pub async fn create(
    db: &AnyPool,
    purpose: Purpose,
    email: &str,
    user_id: Option<&str>,
) -> Result<String, sqlx::Error> {
    let token = secrets::new_secret();
    let now = now();
    sqlx::query(
        "INSERT INTO auth_token (token_hash, purpose, email, user_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(secrets::hash(&token))
    .bind(purpose.as_str())
    .bind(email)
    .bind(user_id)
    .bind(now)
    .bind(now + purpose.seconds())
    .execute(db)
    .await?;
    Ok(token)
}

/// Looks at a link of any purpose without using it up.
pub async fn look(db: &AnyPool, token: &str) -> Result<Link, Refusal> {
    sqlx::query_as("SELECT * FROM auth_token WHERE token_hash = $1 AND expires_at > $2")
        .bind(secrets::hash(token))
        .bind(now())
        .fetch_optional(db)
        .await?
        .ok_or(Refusal::InvalidToken)
}

pub async fn look_for(db: &AnyPool, token: &str, purpose: Purpose) -> Result<Link, Refusal> {
    look(db, token).await.and_then(|link| {
        if link.purpose == purpose.as_str() { Ok(link) } else { Err(Refusal::InvalidToken) }
    })
}

/// One statement decides: two requests with the same link at the same moment can't both get a row back.
pub async fn use_up(db: &mut AnyConnection, token: &str, purpose: Purpose) -> Result<(), Refusal> {
    let used: Option<String> = sqlx::query_scalar(
        "DELETE FROM auth_token WHERE token_hash = $1 AND purpose = $2 AND expires_at > $3 RETURNING token_hash",
    )
    .bind(secrets::hash(token))
    .bind(purpose.as_str())
    .bind(now())
    .fetch_optional(db)
    .await?;
    used.map(|_| ()).ok_or(Refusal::InvalidToken)
}

pub async fn delete_sign_ups(db: &mut AnyConnection, email: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_token WHERE purpose = 'sign_up' AND email = $1").bind(email).execute(db).await?;
    Ok(())
}

pub async fn delete_all(db: &mut AnyConnection, user_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_token WHERE user_id = $1").bind(user_id).execute(db).await?;
    Ok(())
}

/// Ends a user's links, but leaves the resets of an address nobody has proven yet. Whoever took that
/// address could otherwise kill each link before its real owner opens it.
pub async fn delete_but_owners(db: &mut AnyConnection, user: &User) -> Result<(), sqlx::Error> {
    if user.email_confirmed_at.is_some() {
        return delete_all(db, &user.id).await;
    }
    sqlx::query("DELETE FROM auth_token WHERE user_id = $1 AND purpose <> 'reset_password'")
        .bind(&user.id)
        .execute(db)
        .await?;
    Ok(())
}
