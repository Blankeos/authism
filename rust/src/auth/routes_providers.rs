//! Going to a provider, coming back, and deciding whose account that is.

use std::sync::Arc;

use axum::{
    Json,
    extract::{Path, RawQuery, Request, State, rejection::PathRejection},
    http::{HeaderMap, Method, StatusCode, header::LOCATION},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
use sqlx::{AnyConnection, FromRow};
use url::form_urlencoded;

use super::{
    Answer, Auth,
    accounts::{self, Linked},
    db::{self, Tx, User, now},
    limits,
    mail::News,
    providers::{Client, Email, Person, Trade, read_json},
    refusal::Refusal,
    routes_apps::{self, Opens},
    secrets,
    sessions::{self, Fresh, SignedIn},
    visit::{Cookie, Fields, Text, Visit, is_from_app, small_body, was_sent_from_elsewhere},
    words,
};

const FLOW_SECONDS: i64 = 10 * 60;

type Name = Result<Path<String>, PathRejection>;

/// Where a visit to a provider goes, and what for.
struct Trip {
    purpose: Purpose,
    /// A path here, or a phone app's address.
    redirect_url: String,
    /// Only for an app.
    code_challenge: Option<String>,
}

#[derive(Clone, Copy, PartialEq)]
enum Purpose {
    SignIn,
    Link,
}

impl Purpose {
    fn as_str(self) -> &'static str {
        match self {
            Purpose::SignIn => "sign_in",
            Purpose::Link => "link",
        }
    }
}

/// A plain link: `<a href="/auth/sign-in/google">`. An app opens it in the phone's browser, with its own address.
pub async fn start(name: Name, query: RawQuery, request: HeaderMap, visit: Visit) -> Result<Response, Refusal> {
    leave(name, query, request, visit, Purpose::SignIn).await
}

/// Only for an app: finds out who the person is at the provider. The app then links it, with its own token.
pub async fn start_app_link(
    name: Name,
    query: RawQuery,
    request: HeaderMap,
    visit: Visit,
) -> Result<Response, Refusal> {
    leave(name, query, request, visit, Purpose::Link).await
}

async fn leave(
    name: Name,
    RawQuery(query): RawQuery,
    request: HeaderMap,
    visit: Visit,
    purpose: Purpose,
) -> Result<Response, Refusal> {
    let auth = visit.auth();
    if !is_person_going(&request) {
        return Err(Refusal::NotFound);
    }
    let client = known(name, &visit)?;
    if visit.is_app() {
        return Err(Refusal::InvalidRequest); // the phone's browser goes here, not the app
    }
    let query = Query(query.unwrap_or_default());
    let asked = query.get("redirect_url");
    let to_app = asked.as_ref().is_some_and(|url| auth.settings.app_urls.contains(url));
    // Another site must not sign anyone in: its link leads to the page where the person chooses. A phone's
    // browser may call the app another site too. That is fine: only the app gets something, and only for a start
    // of its own.
    if !to_app && was_sent_from_elsewhere(&request) {
        return Ok(see(auth, "/sign-in"));
    }
    let redirect_url = asked.unwrap_or("/".into());
    if !to_app && (purpose == Purpose::Link || !words::is_own_path(&redirect_url)) {
        return Err(Refusal::InvalidRequest);
    }
    let code_challenge = challenge(&query, to_app)?;

    let on_trouble = if to_app { redirect_url.clone() } else { "/sign-in".into() };
    Ok(match go(&visit, client, Trip { purpose, redirect_url, code_challenge }, None).await {
        Ok(url) => (StatusCode::FOUND, [(LOCATION, url)]).into_response(),
        Err(Refusal::TooManyRequests(_)) => see(auth, &with_query(&on_trouble, "error", "too_many_requests")),
        Err(refusal) => see(auth, &with_query(&on_trouble, "error", Trouble::from(refusal).code())),
    })
}

/// Not something that only reads ahead: that would take the place of a visit that is under way. Programs and
/// old browsers say nothing. Chrome says `document` for a prefetch too, so both are needed.
fn is_person_going(request: &HeaderMap) -> bool {
    let is_page = request.get("sec-fetch-dest").is_none_or(|what| what == "document");
    let is_ahead = request.get("sec-purpose").is_some_and(|why| why.as_bytes().starts_with(b"prefetch"));
    is_page && !is_ahead
}

/// An app always needs one, and only S256: its code alone must be worth nothing. A page never does.
fn challenge(query: &Query, to_app: bool) -> Result<Option<String>, Refusal> {
    let (challenge, method) = (query.get("code_challenge"), query.get("code_challenge_method"));
    if !to_app {
        return if challenge.is_none() && method.is_none() { Ok(None) } else { Err(Refusal::InvalidRequest) };
    }
    let is_whole =
        |text: &String| text.len() == 43 && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    let challenge = challenge.filter(is_whole).filter(|_| method.is_none_or(|method| method == "S256"));
    challenge.map(Some).ok_or(Refusal::InvalidRequest)
}

#[derive(Deserialize)]
pub struct Link {
    redirect_url: Option<Text>,
}

/// Linking changes an account, so it starts with a POST from our own page, which then goes to `url`.
pub async fn start_link(
    name: Name,
    asked: Result<Fields<Link>, Refusal>,
    person: Result<Fresh, Refusal>,
    visit: Visit,
) -> Answer {
    let client = known(name, &visit)?;
    let Fields(asked) = asked?;
    let redirect_url = asked.redirect_url.map_or("/".into(), |path| path.0);
    if visit.is_app() || !words::is_own_path(&redirect_url) {
        return Err(Refusal::InvalidRequest);
    }
    let Fresh(person) = person?;
    let trip = Trip { purpose: Purpose::Link, redirect_url, code_challenge: None };
    let url = go(&visit, client, trip, Some(&person)).await?;
    Ok(Json(json!({ "url": url })))
}

/// Remembers the visit, gives this browser its cookie, and returns the provider's address.
async fn go(visit: &Visit, client: &Arc<Client>, trip: Trip, person: Option<&SignedIn>) -> Result<String, Refusal> {
    let auth = visit.auth();
    limits::count_start(auth.db.pool(), &visit.address()).await?;
    let [state, browser, nonce, verifier] = std::array::from_fn(|_| secrets::new_secret());
    let url = client.authorize_url(&auth.http, &state, &verifier, &nonce).await;
    let url = url.map_err(|why| Refusal::Internal(format!("{}: {why}", client.name)))?;
    let (mut tx, user_id) = match person {
        // Signed out, or deleted, while the provider was asked for its address?
        Some(person) => {
            let (tx, user) = sessions::begin_change(visit, person).await?;
            (tx, Some(user.id))
        }
        None => (auth.db.begin().await?, None),
    };
    sqlx::query(
        "INSERT INTO auth_flow (state_hash, browser_hash, provider, purpose, verifier, nonce, redirect_url,
           code_challenge, user_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(secrets::hash(&state))
    .bind(secrets::hash(&browser))
    .bind(&client.name)
    .bind(trip.purpose.as_str())
    .bind(&verifier)
    .bind(&nonce)
    .bind(trip.redirect_url)
    .bind(&trip.code_challenge)
    .bind(user_id)
    .bind(now() + FLOW_SECONDS)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let cookie = if trip.code_challenge.is_some() { Cookie::AppFlow } else { Cookie::Flow };
    visit.set_cookie(cookie, &browser, FLOW_SECONDS);
    Ok(url)
}

#[derive(FromRow)]
struct Flow {
    verifier: String,
    nonce: String,
    purpose: String,
    redirect_url: String,
    /// Only for an app.
    code_challenge: Option<String>,
    /// Who is linking in a browser.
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
    let auth = visit.auth();
    let client = known(name, &visit)?;
    if visit.is_app() {
        return Err(Refusal::InvalidRequest);
    }
    let query = Query(query.unwrap_or_default());
    let flow = match take_flow(&visit, &client.name, query.get("state")).await {
        Ok(flow) => flow,
        // Any site can send someone here. Another visit of theirs, still under way, must not end with it.
        Err(trouble) => return Ok(see(auth, &with_query("/sign-in", "error", trouble.code()))),
    };
    // An app's visit has its own cookie, and must not end a page's visit in the same browser.
    visit.clear_cookie(if flow.code_challenge.is_some() { Cookie::AppFlow } else { Cookie::Flow });
    let stays = flow.user_id.is_some() || flow.code_challenge.is_some();
    let on_trouble = if stays { &flow.redirect_url } else { "/sign-in" };
    Ok(match come_back(&visit, client, &flow, &query).await {
        Ok(Some(code)) => see(auth, &with_query(&flow.redirect_url, "code", &code)),
        Ok(None) => see(auth, &flow.redirect_url),
        Err(trouble) => see(auth, &with_query(on_trouble, "error", trouble.code())),
    })
}

/// A page here, or an app's address, which is whole already.
fn see(auth: &Auth, to: &str) -> Response {
    let to = if to.starts_with('/') { format!("{}{to}", auth.settings.url) } else { to.to_owned() };
    (StatusCode::FOUND, [(LOCATION, to)]).into_response()
}

/// Uses the flow up, but only for the browser that started it: a callback link made by someone else
/// opens nothing, and doesn't disturb them either.
async fn take_flow(visit: &Visit, provider: &str, state: Option<String>) -> Result<Flow, Trouble> {
    let state = state.ok_or(Trouble::Expired)?;
    let browser = |cookie| visit.cookie(cookie).map(secrets::hash);
    sqlx::query_as(
        "DELETE FROM auth_flow
         WHERE state_hash = $1 AND provider = $2 AND expires_at > $3
           AND (code_challenge IS NULL AND browser_hash = $4 OR code_challenge IS NOT NULL AND browser_hash = $5)
         RETURNING *",
    )
    .bind(secrets::hash(&state))
    .bind(provider)
    .bind(now())
    .bind(browser(Cookie::Flow))
    .bind(browser(Cookie::AppFlow))
    .fetch_optional(visit.auth().db.pool())
    .await?
    .ok_or(Trouble::Expired)
}

/// For an app: the code that it trades. The browser stays as it was, signed in or not.
async fn come_back(visit: &Visit, client: &Arc<Client>, flow: &Flow, query: &Query) -> Result<Option<String>, Trouble> {
    if let Some(error) = query.get("error") {
        return Err(if error == "access_denied" || client.provider.cancelled.contains(&error) {
            Trouble::Cancelled
        } else {
            Trouble::Failed
        });
    }
    let auth = visit.auth();
    let code = query.get("code").filter(|code| !code.is_empty()).ok_or(Trouble::Failed)?;
    let extras = client.provider.callback.iter();
    let extras = extras.map(|field| (field.clone(), query.get(field).unwrap_or_default().into())).collect();
    let trade = Trade { code: &code, verifier: &flow.verifier, nonce: &flow.nonce, extras };
    let person = client.who(&auth.http, trade).await;
    let person = person.map_err(|why| Refusal::Internal(format!("{}: {why}", client.name)))?;
    if let Some(user_id) = &flow.user_id {
        return link(visit, client, &person, user_id).await.map(|()| None);
    }
    let challenge = flow.code_challenge.as_deref();
    if flow.purpose == Purpose::Link.as_str() {
        let challenge = challenge.ok_or(Trouble::Failed)?;
        let opens = Opens::Link { provider_user_id: &person.id };
        let mut db = auth.db.pool().acquire().await?;
        return Ok(Some(routes_apps::new_code(&mut db, challenge, &client.name, opens).await?));
    }
    match come_in(visit, client, &person, challenge).await {
        // Two first visits at the same moment: the other one was quicker, and this person is known by now.
        Err(Trouble::AccountExists) if is_known(visit, client, &person).await? => {
            come_in(visit, client, &person, challenge).await
        }
        other => other,
    }
}

/// Known by the provider's permanent id. Someone new whose email has an account comes into that one only
/// when both sides are proven: the account's address, and the provider's word for it.
async fn come_in(
    visit: &Visit,
    client: &Client,
    person: &Person,
    challenge: Option<&str>,
) -> Result<Option<String>, Trouble> {
    let auth = visit.auth();
    let mut tx = auth.db.begin().await?;
    if let Some(user_id) = accounts::owner(&mut tx, &client.name, &person.id).await? {
        // Lock the row, then look again: an unlink or a reset may have come in between.
        let user = db::lock_user(&mut tx, &user_id).await?.ok_or(Trouble::Failed)?;
        if accounts::owner(&mut tx, &client.name, &person.id).await? != Some(user_id) {
            return Err(Trouble::Failed);
        }
        if auth.must_prove(&user) {
            drop(tx);
            if let Some(email) = &user.email {
                auth.mail_confirm(&visit.address(), email, user.id).await;
            }
            return Err(Trouble::ConfirmEmail);
        }
        return open(tx, visit, client, &user, challenge).await;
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
            db::create_user(&mut tx, &user).await.map_err(|error| taken_or(error, Trouble::AccountExists))?;
            user
        }
    };
    let linked = accounts::link(&mut tx, &client.name, &person.id, &user.id).await?;
    if matches!(linked, Linked::Taken) {
        return Err(Trouble::AccountExists);
    }
    let mut others = accounts::of(&mut tx, &user.id).await?;
    others.retain(|other| other.provider != client.name);
    let code = open(tx, visit, client, &user, challenge).await?;
    if is_joining {
        let (provider, others) = (client.provider.name.clone(), auth.open_ways(&others));
        auth.notify_user(&user, News::LinkedByEmail { provider, others });
    }
    Ok(code)
}

/// Lets them in, in the same transaction: a session for this browser, or a code for an app.
async fn open(
    mut tx: Tx,
    visit: &Visit,
    client: &Client,
    user: &User,
    challenge: Option<&str>,
) -> Result<Option<String>, Trouble> {
    let Some(challenge) = challenge else {
        let _ = sessions::sign_in(tx, visit, user, Some(client.name.clone())).await?;
        return Ok(None);
    };
    let code = routes_apps::new_code(&mut tx, challenge, &client.name, Opens::SignIn { user_id: &user.id }).await?;
    tx.commit().await?;
    Ok(Some(code))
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
    match accounts::link(&mut tx, &client.name, &person.id, &user.id).await? {
        Linked::Now => tx.commit().await?,
        Linked::Before => return Ok(()),
        Linked::Taken => return Err(Trouble::AlreadyLinked),
    }
    visit.auth().notify_user(&user, News::Linked(client.provider.name.clone()));
    Ok(())
}

async fn is_known(visit: &Visit, client: &Client, person: &Person) -> Result<bool, sqlx::Error> {
    let mut db = visit.auth().db.pool().acquire().await?;
    Ok(accounts::owner(&mut db, &client.name, &person.id).await?.is_some())
}

fn taken_or(error: sqlx::Error, answer: Trouble) -> Trouble {
    if db::is_taken(&error) { answer } else { error.into() }
}

/// The provider in the path, if we know it and it is set up.
pub fn known(name: Name, visit: &Visit) -> Result<&Arc<Client>, Refusal> {
    let name = name
        .ok()
        .map(|Path(name)| name)
        .filter(|name| visit.auth().settings.is_provider(name))
        .ok_or(Refusal::NotFound)?;
    visit.auth().settings.client(&name).ok_or(Refusal::MethodOff)
}

/// What came in the address.
struct Query(String);

impl Query {
    fn get(&self, key: &str) -> Option<String> {
        form_urlencoded::parse(self.0.as_bytes()).find(|(name, _)| name == key).map(|(_, value)| value.into_owned())
    }
}

/// The address with `name=value` at the end of its query, in place of one it had. The rest stays as it was
/// written.
fn with_query(address: &str, name: &str, value: &str) -> String {
    let (page, rest) =
        address.split_once('#').map_or((address, String::new()), |(page, rest)| (page, format!("#{rest}")));
    let (page, query) = page.split_once('?').unwrap_or((page, ""));
    let is_it = |part: &str| form_urlencoded::parse(part.as_bytes()).any(|(key, _)| key == name);
    let kept = query.split('&').filter(|part| !part.is_empty() && !is_it(part));
    let query: String = kept.map(|part| format!("{part}&")).collect();
    format!("{page}?{query}{name}={value}{rest}")
}

/// Some providers come back with a form, as another site's POST. That brings no cookies, so it only turns
/// into the usual visit, which does all the checking.
pub async fn form_back(State(auth): State<Auth>, request: Request, next: Next) -> Response {
    let name = request.uri().path().strip_prefix("/auth/sign-in/").and_then(|path| path.strip_suffix("/callback"));
    let client = name.and_then(|name| auth.settings.client(name)).filter(|client| client.provider.form_post);
    let Some(client) = client.filter(|_| request.method() == Method::POST) else { return next.run(request).await };
    if is_from_app(request.headers()) {
        return Refusal::InvalidRequest.into_response();
    }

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
