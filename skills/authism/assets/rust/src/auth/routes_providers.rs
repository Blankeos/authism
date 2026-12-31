//! Going to a provider, coming back, and deciding whose account that is.

use std::sync::Arc;

use axum::{
    Json,
    extract::{Path, RawQuery, Request, State, rejection::PathRejection},
    http::{Method, StatusCode, header::LOCATION},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{AnyConnection, FromRow};
use url::form_urlencoded;

use super::{
    Answer, Auth,
    db::{self, User, now},
    limits,
    mail::{News, PASSWORD},
    providers::{Client, Email, Person, Trade, read_json},
    refusal::Refusal,
    routes_email::create_user,
    secrets, sessions,
    settings::is_provider,
    visit::{Cookie, Fields, Text, Visit, small_body},
    words,
};

const FLOW_SECONDS: i64 = 10 * 60;

type Name = Result<Path<String>, PathRejection>;

#[derive(Deserialize)]
pub struct Start {
    return_to: Option<Text>,
    link: Option<bool>,
}

pub async fn start(name: Name, asked: Result<Fields<Start>, Refusal>, visit: Visit) -> Answer {
    let auth = visit.auth();
    let client = known(name, &visit)?;
    let Fields(asked) = asked?;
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
    let url = client.authorize_url(&auth.http, &state, &verifier, &nonce).await;
    let url = url.map_err(|why| Refusal::Internal(format!("{}: {why}", client.name)))?;
    sqlx::query(
        "INSERT INTO auth_flow (state_hash, browser_hash, provider, verifier, nonce, return_to, user_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(secrets::hash(&state))
    .bind(secrets::hash(&browser))
    .bind(&client.name)
    .bind(&verifier)
    .bind(&nonce)
    .bind(return_to)
    .bind(user_id)
    .bind(now() + FLOW_SECONDS)
    .execute(auth.db.pool())
    .await?;
    visit.set_cookie(Cookie::Flow, &browser, FLOW_SECONDS);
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
    let flow = take_flow(&visit, &client.name, query("state")).await;
    visit.clear_cookie(Cookie::Flow);
    let to = match flow {
        Err(trouble) => with_error("/sign-in", trouble.code()),
        Ok(flow) => match come_back(&visit, client, &flow, &query).await {
            Ok(()) => flow.return_to,
            Err(trouble) if flow.user_id.is_some() => with_error(&flow.return_to, trouble.code()),
            Err(trouble) => with_error("/sign-in", trouble.code()),
        },
    };
    Ok((StatusCode::FOUND, [(LOCATION, format!("{}{to}", visit.auth().settings.url))]).into_response())
}

/// Uses the flow up, but only for the browser that started it: a callback link made by someone else
/// opens nothing, and doesn't disturb them either.
async fn take_flow(visit: &Visit, provider: &str, state: Option<String>) -> Result<Flow, Trouble> {
    let (Some(state), Some(browser)) = (state, visit.cookie(Cookie::Flow)) else { return Err(Trouble::Expired) };
    sqlx::query_as(
        "DELETE FROM auth_flow WHERE state_hash = $1 AND browser_hash = $2 AND provider = $3 AND expires_at > $4
         RETURNING *",
    )
    .bind(secrets::hash(&state))
    .bind(secrets::hash(browser))
    .bind(provider)
    .bind(now())
    .fetch_optional(visit.auth().db.pool())
    .await?
    .ok_or(Trouble::Expired)
}

async fn come_back(
    visit: &Visit,
    client: &Arc<Client>,
    flow: &Flow,
    query: impl Fn(&str) -> Option<String>,
) -> Result<(), Trouble> {
    if let Some(error) = query("error") {
        return Err(if error == "access_denied" || client.provider.cancelled.contains(&error) {
            Trouble::Cancelled
        } else {
            Trouble::Failed
        });
    }
    let code = query("code").filter(|code| !code.is_empty()).ok_or(Trouble::Failed)?;
    let extras = client.provider.callback.iter();
    let extras = extras.map(|field| (field.clone(), query(field).unwrap_or_default().into())).collect();
    let trade = Trade { code: &code, verifier: &flow.verifier, nonce: &flow.nonce, extras };
    let person = client.who(&visit.auth().http, trade).await;
    let person = person.map_err(|why| Refusal::Internal(format!("{}: {why}", client.name)))?;
    if let Some(user_id) = &flow.user_id {
        return link(visit, client, &person, user_id).await;
    }
    match come_in(visit, client, &person).await {
        // Two first visits at the same moment: the other one was quicker, and this person is known by now.
        Err(Trouble::AccountExists) if is_known(visit, client, &person).await? => come_in(visit, client, &person).await,
        other => other,
    }
}

/// Known by the provider's permanent id. Someone new whose email has an account comes into that one only
/// when both sides are proven: the account's address, and the provider's word for it.
async fn come_in(visit: &Visit, client: &Client, person: &Person) -> Result<(), Trouble> {
    let auth = visit.auth();
    let mut tx = auth.db.begin().await?;
    if let Some(user_id) = owner(&mut tx, &client.name, &person.id).await? {
        // Lock the row, then look again: an unlink or a reset may have come in between.
        let user = db::lock_user(&mut tx, &user_id).await?.ok_or(Trouble::Failed)?;
        if owner(&mut tx, &client.name, &person.id).await? != Some(user_id) {
            return Err(Trouble::Failed);
        }
        if auth.must_prove(&user) {
            drop(tx);
            if let Some(email) = &user.email {
                auth.mail_confirm(&visit.address(), email, user.id).await;
            }
            return Err(Trouble::ConfirmEmail);
        }
        let _ = sessions::sign_in(tx, visit, &user, Some(client.name.clone())).await?;
        return Ok(());
    }

    let proven = match &person.email {
        Email::Proven(email) => Some(email.clone()),
        // Not kept: it would take the place of whoever it belongs to.
        Email::Claimed(email) if has_account(&mut tx, email).await? => return Err(Trouble::AccountExists),
        Email::Claimed(_) | Email::Missing => None,
    };
    let joined = match &proven {
        Some(email) if auth.settings.link_by_email => open_account(&mut tx, email).await?,
        _ => None,
    };
    let is_joining = joined.is_some();
    let user = match joined {
        Some(user) => user,
        None => {
            let user = User {
                email_confirmed_at: proven.as_ref().map(|_| now()),
                name: person.name.clone(),
                picture: person.picture.clone(),
                ..User::new(proven)
            };
            // The unique email decides, also when two of these come at once.
            create_user(&mut tx, &user).await.map_err(|error| taken_or(error, Trouble::AccountExists))?;
            user
        }
    };
    // Refused as well when this user has another account at the same provider.
    let added = add_identity(&mut tx, &client.name, &person.id, &user.id).await;
    added.map_err(|error| taken_or(error, Trouble::AccountExists))?;
    let mut others = db::linked(&mut tx, &user.id).await?;
    others.retain(|other| *other != client.name);
    let _ = sessions::sign_in(tx, visit, &user, Some(client.name.clone())).await?;
    if is_joining {
        let password = user.password_hash.iter().map(|_| PASSWORD.to_owned());
        let others = password.chain(others.iter().map(|other| auth.settings.label(other))).collect();
        auth.notify_user(&user, News::LinkedByEmail { provider: client.provider.name.clone(), others });
    }
    Ok(())
}

/// The account a proven email opens. One write, so that it is still true while we hold the row.
async fn open_account(db: &mut AnyConnection, email: &str) -> Result<Option<User>, sqlx::Error> {
    sqlx::query_as(
        "UPDATE auth_user SET updated_at = $1
         WHERE email = $2 AND email_confirmed_at IS NOT NULL AND auto_link = 1 RETURNING *",
    )
    .bind(now())
    .bind(email)
    .fetch_optional(db)
    .await
}

async fn has_account(db: &mut AnyConnection, email: &str) -> Result<bool, sqlx::Error> {
    let id: Option<String> =
        sqlx::query_scalar("SELECT id FROM auth_user WHERE email = $1").bind(email).fetch_optional(db).await?;
    Ok(id.is_some())
}

async fn link(visit: &Visit, client: &Client, person: &Person, user_id: &str) -> Result<(), Trouble> {
    let signed_in = sessions::find(visit).await?.filter(|one| one.user.id == user_id).ok_or(Trouble::Expired)?;
    let (mut tx, user) = match sessions::begin_change(visit, &signed_in).await {
        Err(Refusal::SignedOut) => return Err(Trouble::Expired),
        other => other?,
    };
    match owner(&mut tx, &client.name, &person.id).await? {
        Some(id) if id == user.id => return Ok(()),
        Some(_) => return Err(Trouble::AlreadyLinked),
        None => {}
    }
    // Refused as well when this user has another account at the same provider.
    let added = add_identity(&mut tx, &client.name, &person.id, &user.id).await;
    added.map_err(|error| taken_or(error, Trouble::AlreadyLinked))?;
    tx.commit().await?;
    visit.auth().notify_user(&user, News::Linked(client.provider.name.clone()));
    Ok(())
}

async fn is_known(visit: &Visit, client: &Client, person: &Person) -> Result<bool, sqlx::Error> {
    let mut db = visit.auth().db.pool().acquire().await?;
    Ok(owner(&mut db, &client.name, &person.id).await?.is_some())
}

/// Whose this account at a provider is. Found by its permanent id, never by an email.
async fn owner(db: &mut AnyConnection, provider: &str, id: &str) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT user_id FROM auth_identity WHERE provider = $1 AND provider_user_id = $2")
        .bind(provider)
        .bind(id)
        .fetch_optional(db)
        .await
}

async fn add_identity(db: &mut AnyConnection, provider: &str, id: &str, user_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO auth_identity (provider, provider_user_id, user_id, created_at) VALUES ($1, $2, $3, $4)")
        .bind(provider)
        .bind(id)
        .bind(user_id)
        .bind(now())
        .execute(db)
        .await?;
    Ok(())
}

fn taken_or(error: sqlx::Error, answer: Trouble) -> Trouble {
    if db::is_taken(&error) { answer } else { error.into() }
}

/// The provider in the path, if we know it and it is set up.
fn known(name: Name, visit: &Visit) -> Result<&Arc<Client>, Refusal> {
    let name = name.ok().map(|Path(name)| name).filter(|name| is_provider(name)).ok_or(Refusal::NotFound)?;
    visit.auth().settings.client(&name).ok_or(Refusal::MethodOff)
}

/// The path with `error=code` at the end of its query, in place of an `error` it had. The rest stays as it
/// was written.
fn with_error(path: &str, code: &str) -> String {
    let (page, rest) = path.split_once('#').map_or((path, String::new()), |(page, rest)| (page, format!("#{rest}")));
    let (page, query) = page.split_once('?').unwrap_or((page, ""));
    let is_error = |part: &str| form_urlencoded::parse(part.as_bytes()).any(|(name, _)| name == "error");
    let kept = query.split('&').filter(|part| !part.is_empty() && !is_error(part));
    let query: String = kept.map(|part| format!("{part}&")).collect();
    format!("{page}?{query}error={code}{rest}")
}

/// Some providers come back with a form, as another site's POST. That brings no cookies, so it only turns
/// into the usual visit, which does all the checking.
pub async fn form_back(State(auth): State<Auth>, request: Request, next: Next) -> Response {
    let name = request.uri().path().strip_suffix("/callback").and_then(|path| path.rsplit('/').next());
    let client = name.and_then(|name| auth.settings.client(name)).filter(|client| client.provider.form_post);
    let Some(client) = client.filter(|_| request.method() == Method::POST) else { return next.run(request).await };

    let body = match small_body(request.into_body()).await {
        Ok(body) => body,
        Err(refusal) => return refusal.into_response(),
    };
    let field = |name: &str| {
        let value = form_urlencoded::parse(&body).find(|(key, _)| key == name).map(|(_, value)| value.into_owned());
        value.filter(|value| !value.is_empty())
    };
    let mut query = form_urlencoded::Serializer::new(String::new());
    for name in ["state", "code", "error"].into_iter().chain(client.provider.callback.iter().map(String::as_str)) {
        let value = field(name).or_else(|| if name == "name" { name_in(&field("user")?) } else { None });
        if let Some(value) = value {
            query.append_pair(name, &value);
        }
    }
    let to = format!("{}?{}", client.callback_url, query.finish());
    (StatusCode::SEE_OTHER, [(LOCATION, to)]).into_response()
}

/// Apple tells the name only here, only the first time, inside JSON. The email beside it is unsigned, and
/// stays out of the address.
fn name_in(user: &str) -> Option<String> {
    let user = read_json(user.as_bytes())?;
    let parts = ["firstName", "lastName"].map(|part| user["name"][part].as_str());
    let name: Vec<_> = parts.into_iter().flatten().collect();
    Some(name.join(" ").chars().take(200).collect())
}
