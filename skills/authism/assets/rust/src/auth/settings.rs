//! What the environment says. Half a setting, or a dangerous one, stops the server.

use std::{
    env,
    sync::{Arc, Mutex},
};

use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair};
use base64::{Engine, prelude::BASE64_STANDARD};
use serde_json::{Map, Value};
use url::{Host, Url};

use super::{
    provider_data::{InOrder, Provider},
    providers::Client,
};

pub struct Settings {
    pub database_url: String,
    /// `https://app.example.com`: an origin, with no slash at the end.
    pub url: String,
    pub confirm_email: bool,
    pub mail: Option<Mail>,
    /// The providers that are on, in the order of the file.
    pub clients: Vec<Arc<Client>>,
    /// Every provider in the file, on or off.
    providers: Vec<String>,
    /// Whether a provider that proves an email may open the account that has it.
    pub link_by_email: bool,
    /// Makes what is stored of a sign-in code. `None`: there are no codes.
    pub code_key: Option<[u8; 32]>,
    /// Where a phone app may be sent back to.
    pub app_urls: Vec<String>,
    /// Level 2: whether its tables are there and its endpoints are on.
    pub organizations: bool,
    pub trusted_proxies: usize,
    pub token: Option<Token>,
}

pub enum Mail {
    /// Printed, on your own machine.
    Terminal,
    Smtp(Smtp),
}

#[derive(Clone)]
pub struct Smtp {
    pub host: String,
    pub port: u16,
    pub tls: SmtpTls,
    pub from: String,
    pub login: Option<(String, String)>,
}

#[derive(Clone, Copy, PartialEq)]
pub enum SmtpTls {
    StartTls,
    Tls,
    None,
}

pub struct Token {
    pub seed: [u8; 32],
    pub audience: String,
}

impl Settings {
    /// Reads and checks everything. The error names the variable and never shows a value.
    pub fn from_env() -> Result<Self, String> {
        let database_url = database_url()?;
        let smtp = smtp()?;
        let given_url = get("AUTH_URL")?;
        let entries: InOrder<Value> =
            serde_json::from_str(include_str!("providers.json")).map_err(|error| format!("providers.json: {error}"))?;
        let providers = entries.0.iter().map(|(name, _)| name.clone()).collect();
        let mut clients = clients(entries, given_url.as_deref().is_some_and(|url| url.starts_with("https:")))?;

        let url = match given_url {
            Some(url) => own_url(&url)?,
            None if smtp.is_none() && clients.is_empty() => {
                // As browsers write it: without the port when that is 80.
                let own = Url::parse(&format!("http://localhost:{}", port()?)).map_err(|error| error.to_string())?;
                own.origin().ascii_serialization()
            }
            None => return Err("AUTH_URL is missing: where people open the app, like https://app.example.com".into()),
        };

        for client in &mut clients {
            client.callback_url = format!("{url}/auth/sign-in/{}/callback", client.name);
        }

        let (confirm_email, mail) = match get("AUTH_CONFIRM_EMAIL")?.as_deref().unwrap_or("on") {
            "on" if smtp.is_none() => {
                return Err("SMTP_HOST is missing, so nobody could confirm their email. Set SMTP_HOST and SMTP_FROM, \
                            or set AUTH_CONFIRM_EMAIL=off to let people in without confirming"
                    .into());
            }
            "on" => (true, smtp.map(Mail::Smtp)),
            "off" => {
                no_lonely_smtp()?;
                (false, smtp.map(Mail::Smtp))
            }
            "terminal" if smtp.is_some() => {
                return Err("AUTH_CONFIRM_EMAIL is terminal, but SMTP_HOST is set too: choose one".into());
            }
            "terminal" if url.starts_with("https:") => {
                return Err(
                    "AUTH_CONFIRM_EMAIL can only be terminal on your own machine, with an http: AUTH_URL".into()
                );
            }
            "terminal" => {
                no_lonely_smtp()?;
                (true, Some(Mail::Terminal))
            }
            _ => return Err("AUTH_CONFIRM_EMAIL must be on, off or terminal".into()),
        };

        let code_key = key("AUTH_CODE_KEY")?;
        if code_key.is_some() && mail.is_none() {
            return Err("SMTP_HOST is missing: AUTH_CODE_KEY sends codes by mail".into());
        }

        let trusted_proxies = match get("AUTH_TRUSTED_PROXIES")? {
            Some(count) => whole_number(&count).ok_or("AUTH_TRUSTED_PROXIES must be a whole number, 0 or more")?,
            None => 0,
        };

        Ok(Settings {
            database_url,
            app_urls: app_urls(&url)?,
            url,
            confirm_email,
            mail,
            clients: clients.into_iter().map(Arc::new).collect(),
            providers,
            link_by_email: is_on("AUTH_LINK_BY_EMAIL", true)?,
            code_key,
            organizations: organizations()?,
            trusted_proxies,
            token: token()?,
        })
    }

    pub fn client(&self, provider: &str) -> Option<&Arc<Client>> {
        self.clients.iter().find(|client| client.name == provider)
    }

    /// Whether the file has such a provider, on or off.
    pub fn is_provider(&self, name: &str) -> bool {
        self.providers.iter().any(|known| known == name)
    }

    /// What people call a provider.
    pub fn label(&self, provider: &str) -> String {
        self.client(provider).map_or(provider, |client| &client.provider.name).to_owned()
    }

    pub fn is_https(&self) -> bool {
        self.url.starts_with("https:")
    }
}

/// Where the server listens.
pub fn port() -> Result<u16, String> {
    match get("PORT")? {
        Some(port) => port.parse().map_err(|_| "PORT must be a number up to 65535".into()),
        None => Ok(3000),
    }
}

/// A variable's value, without the spaces around it. An empty one counts as not set.
fn get(name: &str) -> Result<Option<String>, String> {
    match env::var(name) {
        Ok(value) => Ok(Some(value.trim().to_owned()).filter(|value| !value.is_empty())),
        Err(env::VarError::NotPresent) => Ok(None),
        Err(env::VarError::NotUnicode(_)) => Err(format!("{name} is not UTF-8")),
    }
}

/// Two variables that only make sense together.
fn pair(one: &str, other: &str) -> Result<Option<(String, String)>, String> {
    match (get(one)?, get(other)?) {
        (Some(a), Some(b)) => Ok(Some((a, b))),
        (None, None) => Ok(None),
        (Some(_), None) => Err(format!("{other} is missing: it goes with {one}")),
        (None, Some(_)) => Err(format!("{one} is missing: it goes with {other}")),
    }
}

pub fn database_url() -> Result<String, String> {
    let value = get("DATABASE_URL")?.ok_or("DATABASE_URL is missing: postgres://… or file:path/to/app.db")?;
    if value.strip_prefix("file:").is_some_and(|path| !path.is_empty()) {
        return Ok(value);
    }
    let unreadable = "DATABASE_URL can't be read. It is postgres://user:password@host/name or file:path/to/app.db, \
                      and / ? # @ in the password must be percent-encoded";
    let url = Url::parse(&value).map_err(|_| unreadable)?;
    // A `/`, `?` or `#` in the password cuts the address there, and the rest of it lands further on.
    let stray = url.path().matches('/').count() > 1
        || url.path().contains(['@', ':'])
        || url.query().is_some_and(|query| query.contains('@'))
        || url.fragment().is_some();
    if !matches!(url.scheme(), "postgres" | "postgresql") || url.host().is_none() || stray {
        return Err(unreadable.into());
    }
    Ok(value)
}

fn own_url(value: &str) -> Result<String, String> {
    let url = Url::parse(value).map_err(|_| "AUTH_URL is not an address like https://app.example.com")?;
    let origin = url.origin().ascii_serialization();
    match url.scheme() {
        "https" | "http" if origin != value => Err(format!("AUTH_URL must be only an origin: write {origin}")),
        "https" => Ok(origin),
        "http" if is_this_machine(&url) => Ok(origin),
        "http" => Err("AUTH_URL must start with https://, except on localhost".into()),
        _ => Err("AUTH_URL must start with https://".into()),
    }
}

/// The other settings of a mail server mean that somebody wanted one.
fn no_lonely_smtp() -> Result<(), String> {
    for other in ["SMTP_FROM", "SMTP_PORT", "SMTP_TLS", "SMTP_USER", "SMTP_PASSWORD"] {
        if get("SMTP_HOST")?.is_none() && get(other)?.is_some() {
            return Err(format!("SMTP_HOST is missing: it goes with {other}"));
        }
    }
    Ok(())
}

fn smtp() -> Result<Option<Smtp>, String> {
    if get("SMTP_HOST")?.is_none() {
        return Ok(None);
    }
    let login = pair("SMTP_USER", "SMTP_PASSWORD")?;
    let tls = match get("SMTP_TLS")?.as_deref() {
        None | Some("starttls") => SmtpTls::StartTls,
        Some("tls") => SmtpTls::Tls,
        Some("none") => SmtpTls::None,
        Some(_) => return Err("SMTP_TLS must be starttls, tls or none".into()),
    };
    let port = match get("SMTP_PORT")? {
        Some(port) => port.parse().map_err(|_| "SMTP_PORT must be a number up to 65535")?,
        None if tls == SmtpTls::Tls => 465,
        None => 587,
    };
    let Some((host, from)) = pair("SMTP_HOST", "SMTP_FROM")? else { return Ok(None) };
    if tls == SmtpTls::None && !matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]") {
        return Err("SMTP_TLS can only be none for a mail server on this machine".into());
    }
    let host = host.trim_matches(['[', ']']).to_owned(); // around an IPv6 address, as in a URL
    Ok(Some(Smtp { host, port, tls, from, login }))
}

/// Whether level 2 is on.
pub fn organizations() -> Result<bool, String> {
    is_on("AUTH_ORGANIZATIONS", false)
}

/// Where a phone app may be sent back to, from a list with commas. Whole addresses only: they are compared
/// letter by letter.
fn app_urls(own: &str) -> Result<Vec<String>, String> {
    let list = get("AUTH_APP_URLS")?.unwrap_or_default();
    let list: Vec<_> = list.split(',').map(str::trim).filter(|url| !url.is_empty()).map(str::to_owned).collect();
    for url in &list {
        if !is_app_url(url) {
            return Err("AUTH_APP_URLS must be whole addresses with commas between them, like \
                        https://phone.example.com/signed-in or com.example.app:/signed-in, without ? # * @ or \\"
                .into());
        }
        if place(url) == place(own) {
            return Err("AUTH_APP_URLS must not be on the address of AUTH_URL: a script there could read what comes \
                        back. Give the app a host of its own"
                .into());
        }
    }
    Ok(list)
}

/// The scheme, host and port, however they are written. A dot at the end of a host names the same one.
fn place(address: &str) -> Option<(String, String, Option<u16>)> {
    let url = Url::parse(address).ok()?;
    let host = url.host_str()?;
    Some((url.scheme().into(), host.strip_suffix('.').unwrap_or(host).into(), url.port_or_known_default()))
}

/// `https://` with a host and a path, or a scheme of the app's own: a domain it owns, backwards.
fn is_app_url(url: &str) -> bool {
    let is_plain = |b: u8| b.is_ascii_graphic() && !b"?#*@\\".contains(&b);
    if !url.bytes().all(is_plain) || Url::parse(url).is_err() {
        return false;
    }
    if let Some(rest) = url.strip_prefix("https://") {
        return rest.find('/').is_some_and(|host| host > 0);
    }
    url.split_once(":/").is_some_and(|(scheme, _)| {
        scheme.contains('.') && !scheme.bytes().any(|b| b.is_ascii_uppercase()) // `Url` checked the rest
    })
}

fn clients(entries: InOrder<Value>, on_https: bool) -> Result<Vec<Client>, String> {
    let pretend = pretend(on_https)?;
    let mut clients = Vec::new();
    for (name, entry) in entries.0 {
        let read = |entry| {
            serde_json::from_value::<Provider>(entry).map_err(|error| format!("providers.json, {name}: {error}"))
        };
        let provider = read(entry.clone())?;
        let var = |part: &str| format!("{name}_{part}").to_uppercase();

        let mut needed = vec![var("client_id")];
        if provider.signed_secret.is_none() {
            needed.push(var("client_secret"));
        }
        let mut given = None;
        for (part, setting) in &provider.settings.0 {
            match setting.default {
                None => needed.push(var(part)),
                Some(_) if get(&var(part))?.is_some() => given = Some(var(part)),
                Some(_) => {}
            }
        }
        for one in &needed {
            if get(one)?.is_some() {
                given = Some(one.clone());
            }
        }
        let Some(given) = given else { continue };
        for one in &needed {
            if get(one)?.is_none() {
                return Err(format!("{one} is missing: it goes with {given}"));
            }
        }

        let mut values = Map::new();
        let mut key = None;
        for (part, setting) in &provider.settings.0 {
            let var = var(part);
            let value = get(&var)?.or(setting.default.clone()).unwrap_or_default();
            if part == "private_key" {
                key = Some(
                    private_key(&value)
                        .ok_or(format!("{var} must be the key's text, from BEGIN to END, with line breaks or \\n"))?,
                );
                continue;
            }
            check_part(part, &value).map_err(|why| format!("{var} {why}"))?;
            // It is compared with the ID token, so another name for the same thing would shut everyone out.
            if setting.claim.is_some() && !setting.any.contains(&value) && !is_uuid(&value) {
                let words = setting.any.join(", ");
                return Err(format!("{var} must be {words}, or an id like 00000000-0000-0000-0000-000000000000"));
            }
            values.insert(part.clone(), value.into());
        }
        clients.push(Client {
            provider: Arc::new(read(filled_in(entry, &values))?),
            discovery: Mutex::default(),
            id: get(&var("client_id"))?.unwrap_or_default(),
            secret: get(&var("client_secret"))?.unwrap_or_default(),
            key,
            values,
            callback_url: String::new(),
            pretend: pretend.clone(),
            name,
        });
    }
    Ok(clients)
}

/// Puts the settings where the entry says `{part}`. Other braces are for later.
fn filled_in(entry: Value, values: &Map<String, Value>) -> Value {
    match entry {
        Value::String(text) => Value::String(values.iter().fold(text, |text, (part, value)| {
            text.replace(&format!("{{{part}}}"), value.as_str().unwrap_or_default())
        })),
        Value::Array(list) => list.into_iter().map(|one| filled_in(one, values)).collect(),
        Value::Object(map) => map.into_iter().map(|(name, one)| (name, filled_in(one, values))).collect(),
        other => other,
    }
}

/// It ends up inside an address, so it may only be one piece of it, unless it is an address itself.
fn check_part(part: &str, value: &str) -> Result<(), &'static str> {
    let is_word = value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    match part {
        "name" if value.chars().count() <= 100 && !value.contains(char::is_control) => Ok(()),
        "name" => Err("must be at most 100 characters, on one line"),
        "issuer" if is_safe_address(value) && !value.contains('?') => Ok(()),
        "issuer" => Err("must be an https address"),
        _ if is_word => Ok(()),
        _ => Err("must be only the name itself, without https:// or /"),
    }
}

/// Only https, and nothing in it that isn't part of the address itself.
pub fn is_safe_address(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| {
        url.scheme() == "https" && url.username().is_empty() && url.password().is_none() && url.fragment().is_none()
    })
}

/// A P-256 key in PEM.
fn private_key(pem: &str) -> Option<EcdsaKeyPair> {
    let pem = pem.replace("\\n", "\n");
    let mut lines = pem.trim().lines().map(str::trim);
    let whole = lines.next()?.starts_with("-----BEGIN ") && lines.next_back()?.starts_with("-----END ");
    let der = BASE64_STANDARD.decode(lines.collect::<String>()).ok().filter(|_| whole)?;
    EcdsaKeyPair::from_private_key_der(&ECDSA_P256_SHA256_FIXED_SIGNING, &der).ok()
}

fn is_uuid(text: &str) -> bool {
    text.len() == 36
        && text.bytes().enumerate().all(|(at, b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => matches!(b, b'0'..=b'9' | b'a'..=b'f'),
        })
}

/// The server that plays every provider, for tests. Only ever on this machine.
fn pretend(on_https: bool) -> Result<Option<String>, String> {
    let Some(value) = get("AUTH_TEST_PROVIDERS")? else { return Ok(None) };
    if !Url::parse(&value).is_ok_and(|url| is_this_machine(&url)) {
        return Err("AUTH_TEST_PROVIDERS is for tests, and may only point at this machine".into());
    }
    if on_https {
        return Err("AUTH_TEST_PROVIDERS is for tests, and can't be used when AUTH_URL is https".into());
    }
    Ok(Some(value.trim_end_matches('/').to_owned()))
}

fn token() -> Result<Option<Token>, String> {
    let Some((_, audience)) = pair("AUTH_TOKEN_KEY", "AUTH_TOKEN_AUDIENCE")? else { return Ok(None) };
    Ok(key("AUTH_TOKEN_KEY")?.map(|seed| Token { seed, audience }))
}

fn key(name: &str) -> Result<Option<[u8; 32]>, String> {
    let Some(value) = get(name)? else { return Ok(None) };
    let bytes = BASE64_STANDARD.decode(value).ok().and_then(|bytes| bytes.try_into().ok());
    bytes.map(Some).ok_or(format!("{name} must be 32 bytes in base64: openssl rand -base64 32"))
}

fn is_on(name: &str, unless_said: bool) -> Result<bool, String> {
    match get(name)?.as_deref() {
        None => Ok(unless_said),
        Some("on") => Ok(true),
        Some("off") => Ok(false),
        Some(_) => Err(format!("{name} must be on or off")),
    }
}

fn whole_number(text: &str) -> Option<usize> {
    text.bytes().all(|b| b.is_ascii_digit()).then(|| text.parse().ok())?
}

fn is_this_machine(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(ip)) => ip.octets() == [127, 0, 0, 1],
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}
