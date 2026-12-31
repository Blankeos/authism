//! Who is signed in. A session is a row; the browser holds only a random token.

use axum::{Json, extract::FromRequestParts, http::request::Parts};
use serde_json::{Value, json};
use sqlx::{Any, AnyConnection, FromRow, Transaction};

use super::{
    db::{self, User, now},
    refusal::Refusal,
    secrets,
    visit::{Cookie, Visit},
};

const HOUR: i64 = 60 * 60;
const DAY: i64 = 24 * HOUR;
/// How long after signing in the dangerous things stay open.
const FRESH: i64 = 10 * 60;

#[derive(Clone, FromRow)]
pub struct Session {
    pub id: String,
    pub user_id: String,
    pub created_at: i64,
    pub last_used_at: i64,
    pub expires_at: i64,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
    /// The provider that opened it. `None`: a password or a link did.
    pub provider: Option<String>,
}

/// Whoever sent this request. As a handler's argument it refuses everyone else with `signed_out`.
pub struct SignedIn {
    pub user: User,
    pub session: Session,
}

/// The same, when they signed in within the last ten minutes. For what a stolen session must not do.
pub struct Fresh(pub SignedIn);

impl SignedIn {
    pub fn is_fresh(&self) -> bool {
        now().saturating_sub(self.session.created_at) <= FRESH
    }
}

impl<S: Sync> FromRequestParts<S> for SignedIn {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Refusal> {
        let visit = Visit::from_request_parts(parts, state).await?;
        find(&visit).await?.ok_or(Refusal::SignedOut)
    }
}

impl<S: Sync> FromRequestParts<S> for Fresh {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Refusal> {
        let person = SignedIn::from_request_parts(parts, state).await?;
        if !person.is_fresh() {
            return Err(Refusal::SignInAgain);
        }
        Ok(Fresh(person))
    }
}

/// The session this browser's cookie opens, if it opens one. Using it keeps it alive.
pub async fn find(visit: &Visit) -> Result<Option<SignedIn>, Refusal> {
    let Some(token) = visit.cookie(Cookie::Session) else { return Ok(None) };
    let db = visit.auth().db.pool();
    let now = now();
    let session: Option<Session> =
        sqlx::query_as("SELECT * FROM auth_session WHERE token_hash = $1 AND expires_at > $2")
            .bind(secrets::hash(token))
            .bind(now)
            .fetch_optional(db)
            .await?;
    let Some(mut session) = session else { return Ok(None) };
    let user =
        sqlx::query_as("SELECT * FROM auth_user WHERE id = $1").bind(&session.user_id).fetch_optional(db).await?;
    let Some(user) = user else { return Ok(None) };

    if now.saturating_sub(session.last_used_at) >= HOUR {
        session.last_used_at = now;
        session.expires_at = ends_at(now, session.created_at);
        let kept = sqlx::query("UPDATE auth_session SET last_used_at = $1, expires_at = $2 WHERE id = $3")
            .bind(session.last_used_at)
            .bind(session.expires_at)
            .bind(&session.id)
            .execute(db)
            .await?;
        // Ended a moment ago, perhaps by a new sign-in in another tab: don't put the old cookie over its new one.
        if kept.rows_affected() == 0 {
            return Ok(None);
        }
        visit.set_cookie(Cookie::Session, token, session.expires_at - now);
    }
    Ok(Some(SignedIn { user, session }))
}

/// A week after it was last used, and 30 days after it was made whatever happens.
fn ends_at(now: i64, created_at: i64) -> i64 {
    (now + 7 * DAY).min(created_at.saturating_add(30 * DAY))
}

/// The end of every way in: makes a session with a new token, commits, and answers who it is. `provider`
/// is what opened it, or `None` for a password or a link.
pub async fn sign_in(
    mut tx: Transaction<'static, Any>,
    visit: &Visit,
    user: &User,
    provider: Option<String>,
) -> Result<Json<Value>, Refusal> {
    let (token, session) = create(&mut tx, visit, &user.id, provider).await?;
    let answer = json!({ "user": user_json(&mut tx, user).await?, "session": session_json(&session, &session.id) });
    tx.commit().await?;
    // They are in by now, so trouble with the session this one replaces only goes to the log.
    if let Err(refusal) = end_this(visit).await {
        refusal.log();
    }
    visit.set_cookie(Cookie::Session, &token, session.expires_at - now());
    Ok(Json(answer))
}

async fn create(
    db: &mut AnyConnection,
    visit: &Visit,
    user_id: &str,
    provider: Option<String>,
) -> Result<(String, Session), sqlx::Error> {
    let token = secrets::new_secret();
    let now = now();
    let session = Session {
        id: secrets::new_id(),
        user_id: user_id.to_owned(),
        created_at: now,
        last_used_at: now,
        expires_at: ends_at(now, now),
        ip: Some(visit.ip()),
        user_agent: visit.user_agent().map(str::to_owned),
        provider,
    };
    sqlx::query(
        "INSERT INTO auth_session
           (id, token_hash, user_id, created_at, last_used_at, expires_at, ip, user_agent, provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(&session.id)
    .bind(secrets::hash(&token))
    .bind(&session.user_id)
    .bind(session.created_at)
    .bind(session.last_used_at)
    .bind(session.expires_at)
    .bind(&session.ip)
    .bind(&session.user_agent)
    .bind(&session.provider)
    .execute(db)
    .await?;
    Ok((token, session))
}

/// Starts a change by someone who is signed in: locks their row, then looks whether this very cookie still
/// opens their session. A stolen one must not change things just after a reset or an unlink put it out.
pub async fn begin_change(visit: &Visit, person: &SignedIn) -> Result<(Transaction<'static, Any>, User), Refusal> {
    let mut tx = visit.auth().db.begin().await?;
    let user = db::lock_user(&mut tx, &person.user.id).await?.ok_or(Refusal::SignedOut)?;
    let token = visit.cookie(Cookie::Session).ok_or(Refusal::SignedOut)?;
    let open: Option<String> =
        sqlx::query_scalar("SELECT id FROM auth_session WHERE id = $1 AND token_hash = $2 AND expires_at > $3")
            .bind(&person.session.id)
            .bind(secrets::hash(token))
            .bind(now())
            .fetch_optional(&mut *tx)
            .await?;
    open.ok_or(Refusal::SignedOut)?;
    Ok((tx, user))
}

pub async fn live(visit: &Visit, user_id: &str) -> Result<Vec<Session>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM auth_session WHERE user_id = $1 AND expires_at > $2 ORDER BY created_at DESC, id")
        .bind(user_id)
        .bind(now())
        .fetch_all(visit.auth().db.pool())
        .await
}

/// Ends the session this browser's cookie names, whoever's it is.
pub async fn end_this(visit: &Visit) -> Result<(), Refusal> {
    if let Some(token) = visit.cookie(Cookie::Session) {
        sqlx::query("DELETE FROM auth_session WHERE token_hash = $1")
            .bind(secrets::hash(token))
            .execute(visit.auth().db.pool())
            .await?;
    }
    Ok(())
}

/// The provider that opened this session. Ask after [`begin_change`]: it may have been unlinked since the
/// session was loaded.
pub async fn opened_by(db: &mut AnyConnection, session: &Session) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT provider FROM auth_session WHERE id = $1").bind(&session.id).fetch_one(db).await
}

/// The provider this browser came into this very account with, if it is still signed in to it.
pub async fn came_with(db: &mut AnyConnection, visit: &Visit, user_id: &str) -> Result<Option<String>, sqlx::Error> {
    let Some(token) = visit.cookie(Cookie::Session) else { return Ok(None) };
    let found: Option<Option<String>> = sqlx::query_scalar(
        "SELECT provider FROM auth_session WHERE token_hash = $1 AND user_id = $2 AND expires_at > $3",
    )
    .bind(secrets::hash(token))
    .bind(user_id)
    .bind(now())
    .fetch_optional(db)
    .await?;
    Ok(found.flatten())
}

/// Gives a session a new token, for the cookie. A copy of the old cookie opens nothing after that. The rest
/// stays, so it is no fresher than before.
pub async fn change_token(db: &mut AnyConnection, session: &Session) -> Result<String, sqlx::Error> {
    let token = secrets::new_secret();
    sqlx::query("UPDATE auth_session SET token_hash = $1 WHERE id = $2")
        .bind(secrets::hash(&token))
        .bind(&session.id)
        .execute(db)
        .await?;
    Ok(token)
}

/// Forgets that this provider opened any of the user's sessions. Another account there could be linked in
/// its place, and a first reset would keep that one.
pub async fn forget_provider(db: &mut AnyConnection, user_id: &str, provider: &str) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE auth_session SET provider = NULL WHERE user_id = $1 AND provider = $2")
        .bind(user_id)
        .bind(provider)
        .execute(db)
        .await?;
    Ok(())
}

/// Whether this user had such a session.
pub async fn end_one(db: &mut AnyConnection, user_id: &str, id: &str) -> Result<bool, sqlx::Error> {
    let done =
        sqlx::query("DELETE FROM auth_session WHERE id = $1 AND user_id = $2").bind(id).bind(user_id).execute(db);
    Ok(done.await?.rows_affected() > 0)
}

pub async fn end_all(db: &mut AnyConnection, user_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_session WHERE user_id = $1").bind(user_id).execute(db).await?;
    Ok(())
}

pub async fn end_others(db: &mut AnyConnection, session: &Session) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM auth_session WHERE user_id = $1 AND id <> $2")
        .bind(&session.user_id)
        .bind(&session.id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn user_json(db: &mut AnyConnection, user: &User) -> Result<Value, sqlx::Error> {
    Ok(json!({
        "id": user.id,
        "email": user.email,
        "email_confirmed": user.email.is_some() && user.email_confirmed_at.is_some(),
        "name": user.name,
        "picture": user.picture,
        "created_at": user.created_at,
        "has_password": user.password_hash.is_some(),
        "providers": db::linked(db, &user.id).await?,
    }))
}

pub fn session_json(session: &Session, current_id: &str) -> Value {
    json!({
        "id": session.id,
        "created_at": session.created_at,
        "last_used_at": session.last_used_at,
        "expires_at": session.expires_at,
        "ip": session.ip,
        "user_agent": session.user_agent,
        "current": session.id == current_id,
    })
}
