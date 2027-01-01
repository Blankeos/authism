//! What every request goes through: where it comes from, its cookies and its body.

use std::{
    collections::HashMap,
    fmt::{self, Formatter},
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use axum::{
    body::{Body, Bytes, to_bytes},
    extract::{ConnectInfo, FromRequestParts, Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde::{
    Deserialize, Deserializer,
    de::{self, DeserializeOwned, IgnoredAny},
};
use serde_json::Value;
use tokio::{sync::oneshot, time::timeout};

use super::{Auth, refusal::Refusal};

const MOST_BYTES: usize = 16 * 1024;
const LONGEST_WAIT: Duration = Duration::from_secs(10);
const SEC_FETCH_SITE: HeaderName = HeaderName::from_static("sec-fetch-site");
const AUTH_CLIENT: HeaderName = HeaderName::from_static("auth-client");
const X_FORWARDED_FOR: HeaderName = HeaderName::from_static("x-forwarded-for");

#[derive(Clone, Copy)]
pub enum Cookie {
    Session,
    /// A visit to a provider.
    Flow,
    /// The same for a phone app, whose visit must not end a page's own in the same browser.
    AppFlow,
    /// Which browser asked for a code.
    Code,
}

/// What a request brings to say who it is.
enum Caller {
    /// Its `Cookie` headers.
    Browser(Vec<String>),
    /// A phone app, with its session's token if it has a good one. Its cookies are never read.
    App(Option<String>),
}

/// One request, as far as the auth cares.
#[derive(Clone)]
pub struct Visit(Arc<Inner>);

struct Inner {
    auth: Auth,
    ip: IpAddr,
    user_agent: Option<String>,
    caller: Caller,
    /// Cookies to send along with whatever the answer turns out to be.
    outgoing: Mutex<Vec<(&'static str, String)>>,
}

impl Visit {
    pub fn auth(&self) -> &Auth {
        &self.0.auth
    }

    pub fn ip(&self) -> String {
        self.0.ip.to_string()
    }

    /// Who the limits count. An IPv6 customer gets a whole /64, so that counts as one.
    pub fn address(&self) -> String {
        match self.0.ip {
            IpAddr::V4(ip) => ip.to_string(),
            IpAddr::V6(ip) => {
                let [a, b, c, d, ..] = ip.segments();
                format!("{a:x}:{b:x}:{c:x}:{d:x}::/64")
            }
        }
    }

    pub fn user_agent(&self) -> Option<&str> {
        self.0.user_agent.as_deref()
    }

    /// Whether a phone app sent it, and not a browser.
    pub fn is_app(&self) -> bool {
        matches!(self.0.caller, Caller::App(_))
    }

    /// The token of a session, wherever this caller keeps it.
    pub fn session_token(&self) -> Option<&str> {
        match &self.0.caller {
            Caller::App(token) => token.as_deref(),
            Caller::Browser(_) => self.cookie(Cookie::Session),
        }
    }

    /// Hands out a session's new token: to a browser in a cookie, where no page can read it, and to an app in
    /// the answer.
    pub fn hand_over(&self, answer: &mut Value, token: &str, max_age: i64) {
        if self.is_app() {
            answer["token"] = token.into();
        } else {
            self.set_cookie(Cookie::Session, token, max_age);
        }
    }

    /// A cookie's value, if it has the form of one of ours.
    pub fn cookie(&self, cookie: Cookie) -> Option<&str> {
        let Caller::Browser(cookies) = &self.0.caller else { return None };
        let name = self.cookie_name(cookie);
        cookies
            .iter()
            .flat_map(|line| line.split(';'))
            .filter_map(|pair| pair.trim().split_once('='))
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value)
            .filter(|value| value.len() == 43)
    }

    /// An app is never sent one.
    pub fn set_cookie(&self, cookie: Cookie, value: &str, max_age: i64) {
        if self.is_app() {
            return;
        }
        let name = self.cookie_name(cookie);
        let secure = if self.auth().settings.is_https() { "; Secure" } else { "" };
        let line = format!("{name}={value}; Path=/; HttpOnly{secure}; SameSite=Lax; Max-Age={max_age}");
        let mut outgoing = self.0.outgoing.lock().unwrap_or_else(PoisonError::into_inner);
        outgoing.retain(|(other, _)| *other != name);
        outgoing.push((name, line));
    }

    pub fn clear_cookie(&self, cookie: Cookie) {
        self.set_cookie(cookie, "", 0);
    }

    /// `__Host-` keeps a subdomain or a plain-http page from planting one.
    fn cookie_name(&self, cookie: Cookie) -> &'static str {
        match (cookie, self.auth().settings.is_https()) {
            (Cookie::Session, true) => "__Host-auth_session",
            (Cookie::Session, false) => "auth_session",
            (Cookie::Flow, true) => "__Host-auth_flow",
            (Cookie::Flow, false) => "auth_flow",
            (Cookie::AppFlow, true) => "__Host-auth_app_flow",
            (Cookie::AppFlow, false) => "auth_app_flow",
            (Cookie::Code, true) => "__Host-auth_code",
            (Cookie::Code, false) => "auth_code",
        }
    }

    fn send_cookies(&self, headers: &mut HeaderMap) {
        let outgoing = self.0.outgoing.lock().unwrap_or_else(PoisonError::into_inner);
        for (_, line) in outgoing.iter() {
            if let Ok(value) = HeaderValue::from_str(line) {
                headers.append(header::SET_COOKIE, value);
            }
        }
    }
}

/// Goes around `/auth` and around your own endpoints: refuses changes asked for by other sites, and pages that
/// pass for an app, and makes [`SignedIn`](super::SignedIn) work.
pub async fn guard(State(auth): State<Auth>, mut request: Request, next: Next) -> Response {
    let headers = request.headers();
    let is_refused = if is_from_app(headers) {
        // A browser adds these by itself, and no script can take them away.
        headers.contains_key(header::ORIGIN) || headers.contains_key(SEC_FETCH_SITE)
    } else {
        changes_something(request.method()) && is_from_elsewhere(headers, &auth.settings.url)
    };
    if is_refused {
        return Refusal::CrossSite.into_response();
    }
    let Some(ConnectInfo(connection)) = request.extensions().get::<ConnectInfo<SocketAddr>>() else {
        // Without it everyone would share one limit.
        let how = "serve the app with into_make_service_with_connect_info::<SocketAddr>()";
        return Refusal::Internal(how.into()).into_response();
    };
    let headers = request.headers();
    let visit = Visit(Arc::new(Inner {
        ip: client_ip(connection.ip(), headers, auth.settings.trusted_proxies),
        user_agent: headers
            .get(header::USER_AGENT)
            .map(|value| String::from_utf8_lossy(value.as_bytes()).chars().take(400).collect())
            .filter(|name: &String| !name.is_empty()),
        caller: if is_from_app(headers) {
            Caller::App(bearer_token(headers))
        } else {
            let cookies = headers.get_all(header::COOKIE).iter();
            Caller::Browser(cookies.map(|value| String::from_utf8_lossy(value.as_bytes()).into_owned()).collect())
        },
        outgoing: Mutex::default(),
        auth,
    }));
    request.extensions_mut().insert(visit.clone());
    // As a task of its own, so that a browser that hangs up can't stop a change halfway: after the
    // commit, but before the owner is told.
    let (done, answer) = oneshot::channel();
    visit.auth().finish_later(async move {
        let _ = done.send(next.run(request).await); // nobody listens any more after a hang-up
    });
    let broke = |_| Refusal::Internal("a request broke".into()).into_response();
    let mut response = answer.await.unwrap_or_else(broke);
    visit.send_cookies(response.headers_mut());
    response
}

/// At most 16 KiB, and not for ever.
pub async fn small_body(body: Body) -> Result<Bytes, Refusal> {
    let body = timeout(LONGEST_WAIT, to_bytes(body, MOST_BYTES)).await.map_err(|_| Refusal::InvalidRequest)?;
    // An error here is a body that is too long, or a browser that went away and won't see the answer.
    body.map_err(|_| Refusal::TooLarge)
}

/// Only around `/auth`: a body must be a small JSON object, also where no field is asked for.
pub async fn read_body(request: Request, next: Next) -> Response {
    if !changes_something(request.method()) {
        return next.run(request).await;
    }
    let (mut parts, body) = request.into_parts();
    match fields_in(&parts.headers, body).await {
        Ok(fields) => parts.extensions.insert(RawFields(fields)),
        Err(refusal) => return refusal.into_response(),
    };
    next.run(Request::from_parts(parts, Body::empty())).await
}

async fn fields_in(headers: &HeaderMap, body: Body) -> Result<String, Refusal> {
    let body = small_body(body).await;
    if body.as_ref().is_ok_and(Bytes::is_empty) {
        return Ok("{}".into());
    }
    let kind = headers.get(header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or_default();
    if !kind.split(';').next().unwrap_or_default().trim().eq_ignore_ascii_case("application/json") {
        return Err(Refusal::NotJson);
    }
    let body = String::from_utf8(body?.into()).map_err(|_| Refusal::InvalidRequest)?;
    let _: HashMap<String, IgnoredAny> = serde_json::from_str(&body).map_err(|_| Refusal::InvalidRequest)?;
    Ok(body)
}

/// A JSON object, not looked into yet.
#[derive(Clone)]
struct RawFields(String);

/// The fields a handler asks for. Put it before the other arguments: a bad body is refused first.
pub struct Fields<T>(pub T);

impl<T: DeserializeOwned, S: Sync> FromRequestParts<S> for Fields<T> {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Refusal> {
        let RawFields(fields) = parts.extensions.remove().ok_or(Refusal::InvalidRequest)?;
        serde_json::from_str(&fields).map(Fields).map_err(|_| Refusal::InvalidRequest)
    }
}

/// Text from a request. A NUL character is refused: PostgreSQL can't store one.
pub struct Text(pub String);

impl<'de> Deserialize<'de> for Text {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        // As bytes, because a `String` refuses half an emoji, which JavaScript can send.
        from.deserialize_byte_buf(TextVisitor)
    }
}

struct TextVisitor;

impl de::Visitor<'_> for TextVisitor {
    type Value = Text;

    fn expecting(&self, f: &mut Formatter) -> fmt::Result {
        f.write_str("text without a NUL")
    }

    fn visit_bytes<E: de::Error>(self, bytes: &[u8]) -> Result<Text, E> {
        let mut text = String::with_capacity(bytes.len());
        for chunk in bytes.utf8_chunks() {
            text.push_str(chunk.valid());
            // The half comes as three bytes, ED first. It becomes one �, like in the other languages,
            // so that a password is the same one everywhere.
            if chunk.invalid().first() == Some(&0xED) {
                text.push(char::REPLACEMENT_CHARACTER);
            }
        }
        if text.contains('\0') { Err(E::custom("NUL")) } else { Ok(Text(text)) }
    }
}

impl<S: Sync> FromRequestParts<S> for Visit {
    type Rejection = Refusal;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Refusal> {
        let missing = || Refusal::Internal("this endpoint needs the guard() layer around it".into());
        parts.extensions.get::<Visit>().cloned().ok_or_else(missing)
    }
}

fn changes_something(method: &Method) -> bool {
    method != Method::GET && method != Method::HEAD
}

/// Both headers absent is fine: that is a program, not a browser, and holds no one's cookies.
fn is_from_elsewhere(headers: &HeaderMap, own: &str) -> bool {
    headers.get_all(header::ORIGIN).iter().any(|origin| origin != own) || was_sent_from_elsewhere(headers)
}

/// The half of it that also says something about a link.
pub fn was_sent_from_elsewhere(headers: &HeaderMap) -> bool {
    headers.get_all(SEC_FETCH_SITE).iter().any(|site| site != "same-origin" && site != "none")
}

/// Whether a phone app says it is one: with its token, or with `Auth-Client: app` while it has none.
pub fn is_from_app(headers: &HeaderMap) -> bool {
    headers.get_all(AUTH_CLIENT).iter().any(|client| client == "app") || bearers(headers).next().is_some()
}

/// What comes after each `Bearer`. Another kind, such as `Basic` in front of a whole site, says nothing here.
fn bearers(headers: &HeaderMap) -> impl Iterator<Item = &[u8]> {
    headers.get_all(header::AUTHORIZATION).iter().filter_map(|value| {
        let (scheme, rest) = value.as_bytes().split_at_checked(6)?;
        let is_bearer = scheme.eq_ignore_ascii_case(b"bearer") && matches!(rest.first(), None | Some(b' ' | b'\t'));
        is_bearer.then_some(rest.trim_ascii())
    })
}

/// The one token, if it has the form of one of ours.
fn bearer_token(headers: &HeaderMap) -> Option<String> {
    let mut all = bearers(headers);
    let token = all.next().filter(|token| token.len() == 43 && token.is_ascii())?;
    if all.next().is_some() { None } else { String::from_utf8(token.to_vec()).ok() }
}

/// The connection's own address, or the one our outermost proxy saw. Counted from the right:
/// everything further left was written by whoever sent the request.
fn client_ip(own: IpAddr, headers: &HeaderMap, proxies: usize) -> IpAddr {
    let forwarded: Vec<&[u8]> =
        headers.get_all(X_FORWARDED_FOR).iter().flat_map(|line| line.as_bytes().split(|b| *b == b',')).collect();
    let claimed = proxies.checked_sub(1).and_then(|n| forwarded.iter().rev().nth(n));
    claimed.and_then(|value| std::str::from_utf8(value).ok()?.trim().parse().ok()).unwrap_or(own).to_canonical()
}
