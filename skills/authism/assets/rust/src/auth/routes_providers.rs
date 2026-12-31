//! Signing in with a provider, like Google or GitHub, and linking them to an account.

use axum::{
    Json,
    extract::{Path, RawQuery, rejection::PathRejection},
    http::{StatusCode, header::LOCATION},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{AnyConnection, FromRow};
use url::form_urlencoded;

use super::{
    Answer,
    db::{self, User, now},
    limits,
    mail::News,
    provider_list::Provider,
    providers::{self, Client, Person, Trade, with_error},
    refusal::Refusal,
    routes_email::create_user,
    secrets,
    sessions,
    visit::{Cookie, Fields, Text, Visit},
    words,
};

const FLOW_SECONDS: i64 = 10 * 60;

type Name = Result<Path<String>, PathRejection>;

#[derive(Deserialize)]
pub struct Start {
    return_to: Option<Text>,
    link: Option<bool>,
}

pub async fn start(name: Name, Fields(asked): Fields<Start>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let client = known(name, &visit)?;
    let return_to = asked.return_to.map_or("/".into(), |path| path.0);
    if !words::is_own_path(&return_to) {
        return Err(Refusal::InvalidRequest);
    }
    let user_id = if asked.link == Some(true) {
        let person = sessions::find(&visit).await?.ok_or(Refusal::SignedOut)?;
        if !person.is_fresh() {
            return Err(Refusal::SignInAgain);
        }
        Some(person.user.id)
    } else {
        None
    };
    limits::count_start(auth.db.pool(), &visit.address()).await?;

    let [state, browser, nonce, verifier] = std::array::from_fn(|_| secrets::new_secret());
    sqlx::query(
        "INSERT INTO auth_flow (state_hash, browser_hash, provider, verifier, nonce, return_to, user_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(secrets::hash(&state))
    .bind(secrets::hash(&browser))
    .bind(client.provider.name)
    .bind(&verifier)
    .bind(&nonce)
    .bind(return_to)
    .bind(user_id)
    .bind(now() + FLOW_SECONDS)
    .execute(auth.db.pool())
    .await?;
    visit.set_cookie(Cookie::Flow, &browser, FLOW_SECONDS);
    let url = client.authorize_url(&callback_url(&visit, client.provider), &state, &verifier, &nonce);
    Ok(Json(json!({ "url": url })))
}

#[derive(FromRow)]
struct Flow {
    verifier: String,
    nonce: String,
    return_to: String,
    /// Who is linking. `None` when signing in.
    user_id: Option<String>,
}

/// How a trip to a provider can end badly: a code for the page, never anything they or the address said.
enum Trouble {
    Expired,
    Cancelled,
    Failed,
    NotVerified,
    AccountExists,
    AlreadyLinked,
    ConfirmEmail,
}

impl Trouble {
    fn code(&self) -> &'static str {
        match self {
            Trouble::Expired => "sign_in_expired",
            Trouble::Cancelled => "sign_in_cancelled",
            Trouble::Failed => "sign_in_failed",
            Trouble::NotVerified => "email_not_verified",
            Trouble::AccountExists => "account_exists",
            Trouble::AlreadyLinked => "already_linked",
            Trouble::ConfirmEmail => "confirm_email",
        }
    }
}

/// Our own trouble looks like the provider's from outside.
impl From<Refusal> for Trouble {
    fn from(refusal: Refusal) -> Self {
        refusal.log();
        Trouble::Failed
    }
}

impl From<sqlx::Error> for Trouble {
    fn from(error: sqlx::Error) -> Self {
        Refusal::from(error).into()
    }
}

pub async fn callback(name: Name, RawQuery(query): RawQuery, visit: Visit) -> Result<Response, Refusal> {
    let client = known(name, &visit)?;
    let query = query.unwrap_or_default();
    let query = |key: &str| {
        form_urlencoded::parse(query.as_bytes()).find(|(name, _)| name == key).map(|(_, value)| value.into_owned())
    };
    let flow = take_flow(&visit, client.provider, query("state")).await;
    visit.clear_cookie(Cookie::Flow);
    let to = match flow {
        Err(trouble) => with_error("/sign-in", trouble.code()),
        Ok(flow) => match come_back(&visit, client, &flow, query("error"), query("code")).await {
            Ok(()) => flow.return_to,
            Err(trouble) if flow.user_id.is_some() => with_error(&flow.return_to, trouble.code()),
            Err(trouble) => with_error("/sign-in", trouble.code()),
        },
    };
    Ok((StatusCode::FOUND, [(LOCATION, format!("{}{to}", visit.auth().settings.url))]).into_response())
}

/// Uses the flow up, but only for the browser that started it: a callback link made by someone else
/// opens nothing, and doesn't disturb them either.
async fn take_flow(visit: &Visit, provider: &'static Provider, state: Option<String>) -> Result<Flow, Trouble> {
    let (Some(state), Some(browser)) = (state, visit.cookie(Cookie::Flow)) else { return Err(Trouble::Expired) };
    sqlx::query_as(
        "DELETE FROM auth_flow WHERE state_hash = $1 AND browser_hash = $2 AND provider = $3 AND expires_at > $4
         RETURNING *",
    )
    .bind(secrets::hash(&state))
    .bind(secrets::hash(browser))
    .bind(provider.name)
    .bind(now())
    .fetch_optional(visit.auth().db.pool())
    .await?
    .ok_or(Trouble::Expired)
}

async fn come_back(
    visit: &Visit,
    client: &Client,
    flow: &Flow,
    error: Option<String>,
    code: Option<String>,
) -> Result<(), Trouble> {
    if let Some(error) = error {
        return Err(if error == "access_denied" { Trouble::Cancelled } else { Trouble::Failed });
    }
    let code = code.ok_or(Trouble::Failed)?;
    let provider = client.provider;
    let trade = Trade {
        code: &code,
        redirect_uri: &callback_url(visit, provider),
        verifier: &flow.verifier,
        nonce: &flow.nonce,
    };
    let person = client.who(&visit.auth().http, trade).await;
    let person = person.map_err(|why| Refusal::Internal(format!("{}: {why}", provider.label)))?;
    match &flow.user_id {
        Some(user_id) => link(visit, provider, &person, user_id).await,
        None => sign_in(visit, provider, person).await,
    }
}

async fn sign_in(visit: &Visit, provider: &'static Provider, person: Person) -> Result<(), Trouble> {
    let auth = visit.auth();
    let mut tx = auth.db.begin().await?;
    if let Some(user_id) = owner(&mut tx, provider, &person.id).await? {
        // Lock the row, then look again: an unlink or a reset may have come in between.
        let user = db::lock_user(&mut tx, &user_id).await?.ok_or(Trouble::Failed)?;
        if owner(&mut tx, provider, &person.id).await? != Some(user_id) {
            return Err(Trouble::Failed);
        }
        if auth.settings.confirm_email && user.email_confirmed_at.is_none() {
            drop(tx);
            auth.mail_confirm(&visit.address(), user).await;
            return Err(Trouble::ConfirmEmail);
        }
        let _ = sessions::sign_in(tx, visit, &user).await?;
        return Ok(());
    }

    let email = person.email.ok_or(Trouble::NotVerified)?;
    let now = now();
    let user =
        User { id: secrets::new_id(), email, email_confirmed_at: Some(now), name: person.name, password_hash: None, created_at: now };
    // The unique keys decide, also when two of these come at once.
    create_user(&mut tx, &user).await.map_err(|error| taken_or(error, Trouble::AccountExists))?;
    add_identity(&mut tx, provider, &person.id, &user.id).await.map_err(|error| taken_or(error, Trouble::AccountExists))?;
    let _ = sessions::sign_in(tx, visit, &user).await?;
    Ok(())
}

async fn link(visit: &Visit, provider: &'static Provider, person: &Person, user_id: &str) -> Result<(), Trouble> {
    let signed_in = sessions::find(visit).await?.filter(|one| one.user.id == user_id).ok_or(Trouble::Expired)?;
    let (mut tx, user) = match sessions::begin_change(visit, &signed_in).await {
        Err(Refusal::SignedOut) => return Err(Trouble::Expired),
        other => other?,
    };
    match owner(&mut tx, provider, &person.id).await? {
        Some(id) if id == user.id => return Ok(()),
        Some(_) => return Err(Trouble::AlreadyLinked),
        None => {}
    }
    // Refused as well when this user has another account at the same provider.
    add_identity(&mut tx, provider, &person.id, &user.id).await.map_err(|error| taken_or(error, Trouble::AlreadyLinked))?;
    tx.commit().await?;
    visit.auth().notify(&user, News::Linked(provider));
    Ok(())
}

/// Whose this Google or GitHub account is. Found by its permanent id, never by an email.
async fn owner(db: &mut AnyConnection, provider: &'static Provider, id: &str) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT user_id FROM auth_identity WHERE provider = $1 AND provider_user_id = $2")
        .bind(provider.name)
        .bind(id)
        .fetch_optional(db)
        .await
}

async fn add_identity(db: &mut AnyConnection, provider: &'static Provider, id: &str, user_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO auth_identity (provider, provider_user_id, user_id, created_at) VALUES ($1, $2, $3, $4)")
        .bind(provider.name)
        .bind(id)
        .bind(user_id)
        .bind(now())
        .execute(db)
        .await?;
    Ok(())
}

fn taken_or(error: sqlx::Error, answer: Trouble) -> Trouble {
    match db::is_taken(&error) {
        true => answer,
        false => error.into(),
    }
}

/// The provider in the path, if we know it and it is set up.
fn known(name: Name, visit: &Visit) -> Result<&Client, Refusal> {
    let provider = name.ok().and_then(|Path(name)| providers::named(&name)).ok_or(Refusal::NotFound)?;
    visit.auth().settings.client(provider.name).ok_or(Refusal::MethodOff)
}

fn callback_url(visit: &Visit, provider: &'static Provider) -> String {
    format!("{}/auth/{}/callback", visit.auth().settings.url, provider.name)
}
