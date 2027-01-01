//! Phone apps, coming back from a provider (RFC 8252, RFC 7636). The browser on the phone brings the app a code
//! that is good for a minute, and worth nothing without the verifier that never left the app.

use axum::extract::{Path, rejection::PathRejection};
use serde::Deserialize;
use sqlx::{AnyConnection, AnyPool, FromRow};

use super::{
    Answer, accounts,
    db::{self, now},
    links,
    mail::News,
    ok,
    refusal::Refusal,
    routes_providers::known,
    secrets,
    sessions::{self, Fresh},
    visit::{Fields, Text, Visit},
};

const CODE_SECONDS: i64 = 60;

/// What a code is good for.
pub enum Opens<'a> {
    /// A session of this user.
    SignIn { user_id: &'a str },
    /// Linking this account at the provider, by whoever's app holds the code.
    Link { provider_user_id: &'a str },
}

pub async fn new_code(
    db: &mut AnyConnection,
    challenge: &str,
    provider: &str,
    opens: Opens<'_>,
) -> Result<String, sqlx::Error> {
    let (purpose, user_id, provider_user_id) = match opens {
        Opens::SignIn { user_id } => ("app_sign_in", Some(user_id), None),
        Opens::Link { provider_user_id } => ("app_link", None, Some(provider_user_id)),
    };
    let code = secrets::new_secret();
    let now = now();
    sqlx::query(
        "INSERT INTO auth_token
           (token_hash, purpose, user_id, code_challenge, provider, provider_user_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(secrets::hash(&code))
    .bind(purpose)
    .bind(user_id)
    .bind(challenge)
    .bind(provider)
    .bind(provider_user_id)
    .bind(now)
    .bind(now + CODE_SECONDS)
    .execute(db)
    .await?;
    Ok(code)
}

#[derive(FromRow)]
struct AppCode {
    token_hash: String,
    /// `None` as well when the account was deleted meanwhile.
    user_id: Option<String>,
    provider: String,
    provider_user_id: Option<String>,
}

#[derive(Deserialize)]
pub struct Trade {
    code: Text,
    code_verifier: Text,
}

impl Trade {
    /// 43 to 128 of the characters that RFC 7636 allows.
    fn is_whole(&self) -> bool {
        let verifier = &self.code_verifier.0;
        (43..=128).contains(&verifier.len())
            && verifier.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
    }

    /// The row this code and this verifier belong to. A wrong verifier finds none, and uses nothing up.
    async fn find(&self, db: &AnyPool, purpose: &str) -> Result<AppCode, Refusal> {
        sqlx::query_as(
            "SELECT token_hash, user_id, provider, provider_user_id FROM auth_token
             WHERE token_hash = $1 AND code_challenge = $2 AND purpose = $3 AND expires_at > $4",
        )
        .bind(secrets::hash(&self.code.0))
        .bind(secrets::challenge(&self.code_verifier.0))
        .bind(purpose)
        .bind(now())
        .fetch_optional(db)
        .await?
        .ok_or(Refusal::InvalidCode)
    }
}

/// The account was found or made when the browser came back. This only makes the session.
pub async fn sign_in(Fields(trade): Fields<Trade>, visit: Visit) -> Answer {
    let auth = visit.auth();
    if !visit.is_app() || !trade.is_whole() {
        return Err(Refusal::InvalidRequest);
    }
    let code = trade.find(auth.db.pool(), "app_sign_in").await?;
    let user_id = code.user_id.ok_or(Refusal::InvalidCode)?;

    let mut tx = auth.db.begin().await?;
    let user = db::lock_user(&mut tx, &user_id).await?.ok_or(Refusal::InvalidCode)?;
    if !links::use_up(&mut tx, &code.token_hash).await? {
        return Err(Refusal::InvalidCode);
    }
    sessions::sign_in(tx, &visit, &user, Some(code.provider)).await
}

/// Links to whoever's token comes along. So a code that somebody else started is worth nothing here.
pub async fn finish_link(
    name: Result<Path<String>, PathRejection>,
    trade: Result<Fields<Trade>, Refusal>,
    person: Result<Fresh, Refusal>,
    visit: Visit,
) -> Answer {
    let auth = visit.auth();
    let client = known(name, &visit)?;
    let Fields(trade) = trade?;
    if !visit.is_app() || !trade.is_whole() {
        return Err(Refusal::InvalidRequest);
    }
    let Fresh(person) = person?;
    let code = trade.find(auth.db.pool(), "app_link").await?;
    let id = code.provider_user_id.filter(|_| code.provider == client.name).ok_or(Refusal::InvalidCode)?;

    let (mut tx, user) = sessions::begin_change(&visit, &person).await?;
    if !links::use_up(&mut tx, &code.token_hash).await? {
        return Err(Refusal::InvalidCode);
    }
    let linked = accounts::link(&mut tx, &client.name, &id, &user.id).await?;
    tx.commit().await?; // the code is used up either way
    match linked {
        accounts::Linked::Now => auth.notify_user(&user, News::Linked(client.provider.name.clone())),
        accounts::Linked::Before => {}
        accounts::Linked::Taken => return Err(Refusal::AlreadyLinked),
    }
    Ok(ok())
}
