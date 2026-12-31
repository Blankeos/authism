//! Talking to a provider: where to send the browser, and who came back. What each one needs is in
//! `providers.json`; nothing here knows any of them by name.

use std::{
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use aws_lc_rs::{rand::SystemRandom, signature::EcdsaKeyPair};
use base64::{
    Engine,
    prelude::{BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD},
};
use reqwest::{
    Client as Http, RequestBuilder, StatusCode,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue},
};
use serde_json::{Map, Value, json};
use tokio::{sync::watch, time::timeout};
use url::form_urlencoded;

use super::{
    db::now,
    jwt,
    provider_data::{Check, InOrder, Method, Provider, Request, TokenAuth, TokenStyle},
    refusal, secrets,
    settings::is_safe_address,
    words,
};

/// How long a discovery document is good for.
const A_DAY: i64 = 24 * 60 * 60;
/// For each request, and for all of them together: a person is waiting.
const LONGEST_REQUEST: Duration = Duration::from_secs(10);
const LONGEST_VISIT: Duration = Duration::from_secs(25);
const MOST_BYTES: usize = 1024 * 1024;
/// The largest whole number that every JSON parser reads the same.
const MOST_EXACT: u64 = (1 << 53) - 1;

/// This app, as one provider knows it.
pub struct Client {
    /// Its name in the file, in paths and in the database.
    pub name: String,
    /// Its entry, with the settings filled in.
    pub provider: Arc<Provider>,
    pub discovery: Mutex<Discovery>,
    pub id: String,
    /// Empty when there is a `key` to sign one with each time.
    pub secret: String,
    pub key: Option<EcdsaKeyPair>,
    /// The settings, by name.
    pub values: Map<String, Value>,
    /// Where it sends people back to.
    pub callback_url: String,
    /// Tests only: one server on this machine that plays every provider.
    pub pretend: Option<String>,
}

/// For a provider that has its addresses in a discovery document: its entry, once that was read.
#[derive(Default)]
pub struct Discovery {
    /// With when it was read.
    kept: Option<(i64, Arc<Provider>)>,
    /// The answer everyone is waiting for, while there is a request under way.
    asking: Option<watch::Receiver<Option<Found>>>,
}

type Found = Result<Arc<Provider>, String>;

/// Who a provider says someone is.
pub struct Person {
    /// The permanent id. The email is only an address.
    pub id: String,
    pub email: Email,
    pub name: Option<String>,
    pub picture: Option<String>,
}

/// An email from a provider, in our form.
pub enum Email {
    /// Its word is good enough to open the account that has this address.
    Proven(String),
    /// Nobody proved it: never store, log or trust it.
    Claimed(String),
    Missing,
}

/// What the callback needs from the start.
pub struct Trade<'a> {
    pub code: &'a str,
    pub verifier: &'a str,
    pub nonce: &'a str,
    /// The entry's `callback` fields, as they came back.
    pub extras: Map<String, Value>,
}

type Pairs = Vec<(String, String)>;

impl Client {
    pub async fn authorize_url(
        self: &Arc<Self>,
        http: &Http,
        state: &str,
        verifier: &str,
        nonce: &str,
    ) -> Result<String, String> {
        let provider = self.ready(http).await?;
        let address = self.at(&provider.authorize);
        // An issuer's address may have a query of its own.
        let (address, own) = address.split_once('?').unwrap_or((&address, ""));
        let mut query = form_urlencoded::Serializer::new(String::new());
        query.extend_pairs(form_urlencoded::parse(own.as_bytes()));
        query.append_pair("response_type", "code");
        query.append_pair(&provider.client_params.0, &self.id);
        query.append_pair("redirect_uri", &self.callback_url);
        query.append_pair("state", state);
        if let Some(scope) = &provider.scope {
            query.append_pair("scope", scope);
        }
        if provider.pkce {
            query.append_pair("code_challenge", &secrets::challenge(verifier));
            query.append_pair("code_challenge_method", "S256");
        }
        if provider.nonce {
            query.append_pair("nonce", nonce);
        }
        if provider.form_post {
            query.append_pair("response_mode", "form_post");
        }
        for (name, value) in &provider.params.0 {
            query.append_pair(name, value);
        }
        // %20 and not +: a few providers read a plus sign as part of the scope.
        let query = query.finish().replace('+', "%20");
        let fragment = provider.fragment.as_ref().map(|text| format!("#{text}")).unwrap_or_default();
        Ok(format!("{address}?{query}{fragment}"))
    }

    /// Trades the code and learns who it is. The error is for the log, and quotes nothing they sent.
    pub async fn who(self: &Arc<Self>, http: &Http, trade: Trade<'_>) -> Result<Person, String> {
        let asking = async { self.ask_who(http, &*self.ready(http).await?, trade).await };
        timeout(LONGEST_VISIT, asking).await.unwrap_or(Err("it took too long".into()))
    }

    async fn ask_who(&self, http: &Http, provider: &Provider, trade: Trade<'_>) -> Result<Person, String> {
        let token = self.trade_code(http, provider, &trade).await?;
        // Everything we were told, by where it was said: `claims.sub`, `user.data.0.id`, `token.openid`.
        let mut told = Map::new();
        if !provider.issuer.is_empty() {
            let claims =
                self.read_id_token(provider, token["id_token"].as_str().ok_or("there was no ID token")?, trade.nonce)?;
            told.insert("claims".into(), claims);
        }
        told.insert("token".into(), token);
        told.insert("settings".into(), Value::Object(self.values.clone()));
        told.insert("callback".into(), Value::Object(trade.extras));
        let mut told = Value::Object(told);
        for (name, request) in &provider.requests.0 {
            let answer = self.ask(http, request, &told).await?;
            told[name] = answer;
        }
        if provider.discover && provider.requests.0.is_empty() {
            told["user"] = told["claims"].clone(); // the ID token says it all
        }
        // Two answers about two people would let one borrow the other's email.
        if let (Some(one), Some(other)) = (look(&told, "claims.sub"), look(&told, "user.sub"))
            && one != other
        {
            return Err("the answers are about two people".into());
        }

        let text = |path: &String| look(&told, path).and_then(Value::as_str);
        let email = provider.email.as_ref().and_then(text).and_then(words::email);
        let proven = provider.verified.as_ref().is_some_and(|checks| checks.iter().all(|check| holds(&told, check)));
        let names: Vec<_> = provider.display_name.iter().filter_map(text).collect();
        let picture = match &provider.picture {
            Some(address) if address.contains('{') => fill(address, &told, encode).ok(),
            Some(path) => text(path).map(str::to_owned),
            None => None,
        };
        Ok(Person {
            id: permanent_id(&told, &provider.user_id)?,
            email: match email {
                Some(email) if proven => Email::Proven(email),
                Some(email) => Email::Claimed(email),
                None => Email::Missing,
            },
            name: words::provider_name(&names.join(" ")),
            picture: picture.and_then(|address| words::picture(&address)),
        })
    }

    /// Whether an identity from before can still sign in: its id is from the server or tenant that is set now.
    pub fn opens(&self, id: &str) -> bool {
        let paths = &self.provider.user_id;
        let parts: Vec<_> = id.split(':').collect();
        self.provider.settings.0.iter().all(|(name, setting)| {
            let is_it =
                |path: &String| path.strip_prefix("settings.") == Some(name) || Some(path) == setting.claim.as_ref();
            let Some(place) = paths.iter().position(is_it).filter(|_| paths.len() > 1) else { return true };
            let today = self.values.get(name).and_then(Value::as_str).unwrap_or_default();
            setting.any.iter().any(|word| word == today) || parts.get(place) == Some(&as_part(today).as_str())
        })
    }

    /// The entry, once its addresses are known. A document is kept for a day. Then it is asked for again on
    /// the side: nobody waits for that, and trouble there changes nothing.
    async fn ready(self: &Arc<Self>, http: &Http) -> Found {
        if !self.provider.discover {
            return Ok(self.provider.clone());
        }
        let (kept, mut asking) = {
            let mut discovery = self.discovery.lock().unwrap_or_else(PoisonError::into_inner);
            let kept = discovery.kept.clone();
            if let Some((_, found)) = kept.as_ref().filter(|(at, _)| now() - at < A_DAY) {
                return Ok(found.clone());
            }
            // Whoever comes while it is being asked waits for the same answer.
            let asked = discovery.asking.clone().filter(|asking| asking.has_changed().is_ok());
            (kept, asked.unwrap_or_else(|| discovery.asking.insert(self.clone().start_asking(http)).clone()))
        };
        if let Some((_, old)) = kept {
            return Ok(old);
        }
        match asking.wait_for(Option::is_some).await {
            Ok(answer) => answer.clone().unwrap_or(Err("there is no answer".into())),
            Err(_) => Err("discovery broke".into()),
        }
    }

    /// As a task of its own: it belongs to everyone who waits, not to whoever came first.
    fn start_asking(self: Arc<Self>, http: &Http) -> watch::Receiver<Option<Found>> {
        let (tell, asking) = watch::channel(None);
        let http = http.clone();
        tokio::spawn(async move {
            let found = self.discover(&http).await.map(Arc::new);
            let mut discovery = self.discovery.lock().unwrap_or_else(PoisonError::into_inner);
            discovery.asking = None; // a failure is not kept: the next visit asks again
            match &found {
                Ok(found) => discovery.kept = Some((now(), found.clone())),
                Err(why) if discovery.kept.is_some() => {
                    refusal::log(format_args!("{}: the discovery document is an old one: {why}", self.name));
                }
                Err(_) => {}
            }
            let _ = tell.send(Some(found));
        });
        asking
    }

    async fn discover(&self, http: &Http) -> Result<Provider, String> {
        let issuer = self.provider.issuer.first().ok_or("there is no issuer")?;
        let address = format!("{}/.well-known/openid-configuration", issuer.strip_suffix('/').unwrap_or(issuer));
        let found = fetch(http.get(self.at(&address)), HeaderMap::new()).await?;
        if found["issuer"] != **issuer {
            return Err("the discovery document is another issuer's".into());
        }
        let usable = |field: &str| {
            let address = found[field].as_str().filter(|address| is_safe_address(address));
            address.map(str::to_owned).ok_or(format!("the discovery document has no usable {field}"))
        };
        let in_body = found["token_endpoint_auth_methods_supported"]
            .as_array()
            .is_some_and(|ways| ways.iter().any(|way| way == "client_secret_post"));
        let mut requests = Vec::new();
        if found.get("userinfo_endpoint").is_some() {
            let user = Request {
                url: usable("userinfo_endpoint")?,
                method: Method::Get,
                headers: InOrder::default(),
                bearer: true,
                json: None,
                form: None,
                pick: None,
            };
            requests.push(("user".into(), user));
        }
        Ok(Provider {
            authorize: usable("authorization_endpoint")?,
            token: usable("token_endpoint")?,
            token_auth: if in_body { TokenAuth::Body } else { TokenAuth::Basic },
            requests: InOrder(requests),
            ..Provider::clone(&self.provider)
        })
    }

    async fn trade_code(&self, http: &Http, provider: &Provider, trade: &Trade<'_>) -> Result<Value, String> {
        let secret = match (&provider.signed_secret, &self.key) {
            (Some(audience), Some(key)) => self.sign_secret(audience, key)?,
            _ => self.secret.clone(),
        };
        let mut headers = headers(&provider.token_headers.0)?;
        let mut fields: Pairs = vec![
            ("grant_type".into(), "authorization_code".into()),
            ("code".into(), trade.code.into()),
            ("redirect_uri".into(), self.callback_url.clone()),
        ];
        if provider.pkce {
            fields.push(("code_verifier".into(), trade.verifier.into()));
        }
        if provider.token_auth == TokenAuth::Basic {
            let both = BASE64_STANDARD.encode(format!("{}:{}", encode(&self.id), encode(&secret)));
            headers.insert(AUTHORIZATION, hidden(&format!("Basic {both}"))?);
        } else {
            fields.push((provider.client_params.0.clone(), self.id.clone()));
            fields.push((provider.client_params.1.clone(), secret));
        }
        for extra in &provider.token_extras {
            let value = trade.extras.get(extra).and_then(Value::as_str).unwrap_or_default();
            fields.push((extra.clone(), value.into()));
        }

        let address = self.at(&provider.token);
        let request = match provider.token_style {
            TokenStyle::Form => with_form(http.post(address), &fields),
            TokenStyle::Json => {
                let fields: Map<_, _> = fields.into_iter().map(|(name, value)| (name, value.into())).collect();
                with_json(http.post(address), &Value::Object(fields))
            }
            TokenStyle::Query => http.get(format!("{address}?{}", form(&fields))),
        };
        let answer = fetch(request, headers).await?;
        // Also where only the ID token is read: some report a bad code with status 200.
        let is_whole = answer["access_token"].as_str().is_some_and(|token| !token.is_empty());
        if is_whole { Ok(answer) } else { Err("there was no access token".into()) }
    }

    /// A signed note in place of a fixed secret, good for five minutes.
    fn sign_secret(&self, audience: &str, key: &EcdsaKeyPair) -> Result<String, String> {
        let now = now();
        let note = jwt::unsigned(
            json!({ "alg": "ES256", "kid": self.values.get("key_id") }),
            json!({
                "iss": self.values.get("team_id"), "iat": now, "exp": now + 5 * 60, "aud": audience, "sub": self.id,
            }),
        );
        let signature =
            key.sign(&SystemRandom::new(), note.as_bytes()).map_err(|_| "the client secret can't be signed")?;
        Ok(format!("{note}.{}", BASE64_URL_SAFE_NO_PAD.encode(signature)))
    }

    /// The signature isn't checked, because the token comes straight from the provider over TLS (OpenID
    /// Connect Core 3.1.3.7). Never do this with an ID token from anywhere else.
    fn read_id_token(&self, provider: &Provider, token: &str, nonce: &str) -> Result<Value, String> {
        let claims = token.split('.').nth(1).and_then(|part| BASE64_URL_SAFE_NO_PAD.decode(part).ok());
        let claims: Value = claims.and_then(|json| read_json(&json)).ok_or("the ID token can't be read")?;
        let told = json!({ "claims": claims });
        let now = now();

        if !provider
            .issuer
            .iter()
            .any(|issuer| fill(issuer, &told, str::to_owned).is_ok_and(|issuer| claims["iss"] == issuer))
        {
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
        if provider.nonce && claims["nonce"] != nonce {
            return Err("the ID token is from another sign-in".into());
        }
        if !claims["sub"].as_str().is_some_and(|id| !id.is_empty()) {
            return Err("the ID token names nobody".into());
        }
        for (name, setting) in &provider.settings.0 {
            let Some(claim) = &setting.claim else { continue };
            let wanted = self.values.get(name);
            let any = setting.any.iter().any(|word| wanted.is_some_and(|wanted| wanted == word));
            if !any && look(&told, claim) != wanted {
                return Err(format!("the ID token is for another {name}"));
            }
        }
        Ok(claims)
    }

    async fn ask(&self, http: &Http, request: &Request, told: &Value) -> Result<Value, String> {
        let token = told["token"]["access_token"].as_str().filter(|token| !token.is_empty());
        let token = token.ok_or("there was no access token")?;
        let mut known = told.clone();
        known["access_token"] = token.into();
        known["client_id"] = self.id.as_str().into();
        let filled = |pairs: &InOrder<String>| -> Result<Pairs, String> {
            pairs.0.iter().map(|(name, value)| Ok((name.clone(), fill(value, &known, str::to_owned)?))).collect()
        };

        let mut headers = headers(&filled(&request.headers)?)?;
        if request.bearer {
            headers.insert(AUTHORIZATION, hidden(&format!("Bearer {token}"))?);
        }
        let address = fill(&self.at(&request.url), &known, encode)?;
        let mut call = match request.method {
            Method::Get => http.get(address),
            Method::Post => http.post(address),
        };
        if let Some(body) = &request.json {
            call = with_json(call, body);
        } else if let Some(fields) = &request.form {
            call = with_form(call, &filled(fields)?);
        }
        let answer = fetch(call, headers).await?;
        let Some(wanted) = &request.pick else { return Ok(answer) };
        let list = answer.as_array().ok_or("the answer isn't a list")?;
        let fits = |one: &&Value| wanted.0.iter().all(|(key, value)| one.get(key) == Some(value));
        Ok(list.iter().find(fits).cloned().unwrap_or_default())
    }

    /// The address itself, or the same one at the pretend server: https://a.example/b is its /a.example/b.
    fn at(&self, address: &str) -> String {
        match (&self.pretend, address.strip_prefix("https://")) {
            (Some(pretend), Some(rest)) => format!("{pretend}/{rest}"),
            _ => address.to_owned(),
        }
    }
}

/// `user.data.0.id` in what we were told. A key may hold dots itself (`user.https://slack.com/team_id`),
/// so the whole rest is tried as one key first.
fn look<'a>(told: &'a Value, path: &str) -> Option<&'a Value> {
    let inside = |key: &str| match told {
        Value::Object(map) => map.get(key),
        Value::Array(list) => list.get(key.parse::<usize>().ok()?),
        _ => None,
    };
    inside(path).or_else(|| {
        let (key, rest) = path.split_once('.')?;
        look(inside(key)?, rest)
    })
}

/// One check of the file. `"true"` is not `true`.
fn holds(told: &Value, check: &Check) -> bool {
    let check = match check {
        Check::Any(checks) => return checks.any.iter().any(|check| holds(told, check)),
        Check::One(check) => check,
    };
    let value = look(told, &check.path);
    let text = value.and_then(Value::as_str);
    if let Some(wanted) = &check.is {
        return value.is_some_and(|value| wanted.contains(value));
    }
    match &check.ends {
        Some(end) => text.is_some_and(|text| text.to_lowercase().ends_with(end.as_str())),
        None => text.is_some_and(|text| !text.is_empty()),
    }
}

/// Several parts when one alone is unique only inside a team or on one server. Written so that no two lists
/// look the same.
fn permanent_id(told: &Value, paths: &[String]) -> Result<String, String> {
    let parts: Option<Vec<String>> = paths
        .iter()
        .map(|path| match look(told, path)? {
            // U+FFFD stands for something unreadable, so two people could share it.
            Value::String(id) if !id.is_empty() && !id.contains(['\0', char::REPLACEMENT_CHARACTER]) => {
                Some(id.clone()).filter(|id| id.chars().count() <= 255)
            }
            Value::Number(id) => id.as_u64().filter(|id| *id <= MOST_EXACT).map(|id| id.to_string()),
            _ => None,
        })
        .collect();
    let parts = parts.ok_or("the answer has no permanent id")?;
    Ok(match parts.as_slice() {
        [one] => one.clone(),
        several => several.iter().map(|part| as_part(part)).collect::<Vec<_>>().join(":"),
    })
}

fn as_part(text: &str) -> String {
    text.replace('%', "%25").replace(':', "%3A")
}

/// Puts what we were told where the file says `{claims.tid}`. A missing one is trouble, not an empty text.
fn fill(text: &str, told: &Value, write: impl Fn(&str) -> String) -> Result<String, String> {
    let mut filled = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('{') {
        let (path, after) = after.split_once('}').ok_or("a { has no }")?;
        let value = look(told, path).and_then(Value::as_str).filter(|value| !value.is_empty());
        filled += before;
        filled += &write(value.ok_or(format!("there was no {path}"))?);
        rest = after;
    }
    Ok(filled + rest)
}

/// For one piece of an address.
fn encode(text: &str) -> String {
    form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>().replace('+', "%20")
}

fn form(fields: &[(String, String)]) -> String {
    form_urlencoded::Serializer::new(String::new()).extend_pairs(fields).finish()
}

fn with_form(request: RequestBuilder, fields: &[(String, String)]) -> RequestBuilder {
    request.header(CONTENT_TYPE, "application/x-www-form-urlencoded").body(form(fields))
}

fn with_json(request: RequestBuilder, body: &Value) -> RequestBuilder {
    request.header(CONTENT_TYPE, "application/json").body(body.to_string())
}

fn headers(pairs: &[(String, String)]) -> Result<HeaderMap, String> {
    let header = |(name, value): &(String, String)| Some((name.parse::<HeaderName>().ok()?, value.parse().ok()?));
    pairs.iter().map(header).collect::<Option<_>>().ok_or("a header can't be sent".into())
}

/// A header with a secret in it.
fn hidden(value: &str) -> Result<HeaderValue, String> {
    let mut value: HeaderValue = value.parse().map_err(|_| "a header can't be sent")?;
    value.set_sensitive(true);
    Ok(value)
}

/// Gives up after 10 seconds and follows no redirects: one would carry our secret along.
pub fn http_client() -> Result<Http, String> {
    Http::builder()
        .user_agent("authism")
        .default_headers(HeaderMap::from_iter([(ACCEPT, HeaderValue::from_static("application/json"))]))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(LONGEST_REQUEST)
        .build()
        .map_err(|error| error.to_string())
}

/// The error never holds the address or the answer: either may have a token in it.
async fn fetch(request: RequestBuilder, headers: HeaderMap) -> Result<Value, String> {
    let trouble = |error: reqwest::Error| error.without_url().to_string();
    let mut answer = request.headers(headers).send().await.map_err(trouble)?;
    if answer.status() != StatusCode::OK {
        return Err(format!("the answer was {}", answer.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(piece) = answer.chunk().await.map_err(trouble)? {
        if body.len() + piece.len() > MOST_BYTES {
            return Err("the answer is too long".into());
        }
        body.extend_from_slice(&piece);
    }
    read_json(&body).ok_or("the answer isn't JSON".into())
}

/// Forgives half a character, which serde_json doesn't: a name that a provider cut in the middle of an
/// emoji would keep that person out. It becomes one `\u{fffd}`, as in a browser.
pub fn read_json(json: &[u8]) -> Option<Value> {
    let json = String::from_utf8_lossy(json);
    serde_json::from_str(&json).or_else(|_| serde_json::from_str(&whole_characters(&json))).ok()
}

/// Replaces each `\ud83d` that has no other half.
fn whole_characters(json: &str) -> String {
    let unit = |text: &str| u16::from_str_radix(text.strip_prefix("\\u")?.get(..4)?, 16).ok();
    let mut whole = String::with_capacity(json.len());
    let mut rest = json;
    while let Some(at) = rest.find('\\') {
        let (before, escape) = rest.split_at(at);
        whole += before;
        let length = match unit(escape) {
            Some(0xD800..=0xDBFF) if matches!(escape.get(6..).and_then(unit), Some(0xDC00..=0xDFFF)) => 12,
            Some(0xD800..=0xDFFF) => {
                whole.push(char::REPLACEMENT_CHARACTER);
                rest = &escape[6..];
                continue;
            }
            // The backslash and what it escapes, so that the second of two backslashes starts nothing.
            _ => 1 + escape[1..].chars().next().map_or(0, char::len_utf8),
        };
        whole += &escape[..length];
        rest = &escape[length..];
    }
    whole + rest
}
