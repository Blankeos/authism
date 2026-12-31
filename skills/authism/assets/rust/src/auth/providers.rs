//! Talking to a provider: where to send the browser, and who came back. Which ones there are and how
//! they differ is in `provider_list.rs`; nothing here knows any of them by name.

use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use reqwest::{Client as Http, RequestBuilder, header::{ACCEPT, CONTENT_TYPE}};
use serde_json::Value;
use url::form_urlencoded;

use super::{
    db::now,
    provider_list::{Address, PROVIDERS, Provider, Who},
    secrets, words,
};

const MOST_BYTES: usize = 1024 * 1024;

/// This app, as one provider knows it.
pub struct Client {
    pub provider: &'static Provider,
    pub id: String,
    pub secret: String,
    /// Tests only: which variables point at a pretend provider, and where.
    pub pretend: Vec<(&'static str, String)>,
}

/// Who a provider says someone is.
pub struct Person {
    /// The permanent id. The email is only an address.
    pub id: String,
    /// In our form, and only when the provider verified it.
    pub email: Option<String>,
    pub name: Option<String>,
}

/// What the callback needs from the start.
pub struct Trade<'a> {
    pub code: &'a str,
    pub redirect_uri: &'a str,
    pub verifier: &'a str,
    pub nonce: &'a str,
}

pub fn named(name: &str) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|one| one.name == name)
}

impl Client {
    pub fn authorize_url(&self, redirect_uri: &str, state: &str, verifier: &str, nonce: &str) -> String {
        let mut query = form_urlencoded::Serializer::new(String::new());
        query.extend_pairs([
            ("response_type", "code"),
            ("client_id", &self.id),
            ("redirect_uri", redirect_uri),
            ("state", state),
            ("code_challenge", &secrets::challenge(verifier)),
            ("code_challenge_method", "S256"),
            ("scope", self.provider.scope),
        ]);
        query.extend_pairs(self.provider.params);
        if let Who::IdToken { .. } = self.provider.who {
            query.append_pair("nonce", nonce);
        }
        format!("{}?{}", self.at(&self.provider.authorize_url), query.finish())
    }

    /// Trades the code and learns who it is. The error is for the log, and quotes nothing they sent.
    pub async fn who(&self, http: &Http, trade: Trade<'_>) -> Result<Person, String> {
        let form = form_urlencoded::Serializer::new(String::new())
            .extend_pairs([
                ("grant_type", "authorization_code"),
                ("client_id", &self.id),
                ("client_secret", &self.secret),
                ("code", trade.code),
                ("redirect_uri", trade.redirect_uri),
                ("code_verifier", trade.verifier),
            ])
            .finish();
        let request = http
            .post(self.at(&self.provider.token_url))
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(form);
        let answer = fetch(request).await?;
        // Some report a bad code with status 200.
        if answer.get("error").is_some() {
            return Err("the code was refused".into());
        }
        match &self.provider.who {
            Who::IdToken { issuer, also } => {
                let token = answer["id_token"].as_str().ok_or("there was no ID token")?;
                let issuer = self.at(issuer);
                // The other names are the real one's. A pretend issuer has only its own.
                let also = if self.pretend.is_empty() { also } else { &[][..] };
                self.read_id_token(token, trade.nonce, |iss| iss == issuer || also.contains(&iss))
            }
            Who::Profile { url, id, name, emails_url } => {
                let token = answer["access_token"].as_str().ok_or("there was no access token")?;
                let profile = fetch(http.get(self.at(url)).bearer_auth(token)).await?;
                let id = profile.pointer(id).and_then(permanent_id).ok_or("the answer names nobody")?;
                let emails = fetch(http.get(self.at(emails_url)).bearer_auth(token)).await?;
                let proven = emails.as_array().and_then(|list| {
                    list.iter().find(|one| one["primary"] == true && one["verified"] == true)
                });
                Ok(Person {
                    id,
                    email: proven.and_then(|one| one["email"].as_str()).and_then(words::email),
                    name: profile.pointer(name).and_then(Value::as_str).and_then(words::provider_name),
                })
            }
        }
    }

    /// The signature isn't checked, because the token comes straight from the provider over TLS (OpenID
    /// Connect Core 3.1.3.7). Never do this with an ID token from anywhere else.
    fn read_id_token(&self, token: &str, nonce: &str, is_issuer: impl Fn(&str) -> bool) -> Result<Person, String> {
        let claims = token.split('.').nth(1).and_then(|part| BASE64_URL_SAFE_NO_PAD.decode(part).ok());
        let claims: Value =
            claims.and_then(|json| serde_json::from_slice(&json).ok()).ok_or("the ID token can't be read")?;
        let now = now();

        if !claims["iss"].as_str().is_some_and(is_issuer) {
            return Err("the ID token is from someone else".into());
        }
        let for_us = match &claims["aud"] {
            Value::Array(list) => matches!(list.as_slice(), [one] if *one == self.id),
            one => *one == self.id,
        };
        if !for_us {
            return Err("the ID token is for another app".into());
        }
        if !claims["exp"].as_f64().is_some_and(|exp| exp > (now - 60) as f64) {
            return Err("the ID token is too old".into());
        }
        if !claims["iat"].as_f64().is_some_and(|iat| iat <= (now + 5 * 60) as f64) {
            return Err("the ID token is from the future".into());
        }
        if claims["nonce"] != nonce {
            return Err("the ID token is from another sign-in".into());
        }
        let id = claims["sub"].as_str().filter(|id| !id.is_empty()).ok_or("the ID token names nobody")?;
        let verified = claims["email_verified"] == true;
        Ok(Person {
            id: id.to_owned(),
            email: claims["email"].as_str().filter(|_| verified).and_then(words::email),
            name: claims["name"].as_str().and_then(words::provider_name),
        })
    }

    fn at(&self, address: &Address) -> String {
        let (var, path) = address.pretend;
        match self.pretend.iter().find(|(name, _)| *name == var) {
            Some((_, origin)) => format!("{origin}{path}"),
            None => address.real.to_owned(),
        }
    }
}

/// A number or a text, whichever the provider uses. Never an empty one: everybody would share it.
fn permanent_id(id: &Value) -> Option<String> {
    match id {
        Value::Number(id) => id.as_u64().map(|id| id.to_string()),
        Value::String(id) if !id.is_empty() => Some(id.clone()),
        _ => None,
    }
}

/// The client gives up after 10 seconds and follows no redirects: one would carry our secret along.
pub fn http_client() -> Result<Http, String> {
    Http::builder()
        .user_agent("authism")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|error| error.to_string())
}

async fn fetch(request: RequestBuilder) -> Result<Value, String> {
    let trouble = |error: reqwest::Error| error.without_url().to_string();
    let mut answer = request.header(ACCEPT, "application/json").send().await.map_err(trouble)?;
    if !answer.status().is_success() {
        return Err(format!("status {}", answer.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(piece) = answer.chunk().await.map_err(trouble)? {
        if body.len() + piece.len() > MOST_BYTES {
            return Err("the answer is too long".into());
        }
        body.extend_from_slice(&piece);
    }
    serde_json::from_slice(&body).map_err(|_| "the answer isn't JSON".into())
}

/// Adds `error=code` to a path in this app, before any `#`.
pub fn with_error(path: &str, code: &str) -> String {
    let (page, rest) = path.split_once('#').map_or((path, String::new()), |(page, rest)| (page, format!("#{rest}")));
    let joint = if page.contains('?') { '&' } else { '?' };
    format!("{page}{joint}error={code}{rest}")
}
