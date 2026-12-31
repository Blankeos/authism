//! What the environment says. Half a setting, or a dangerous one, stops the server.

use std::env;

use base64::{Engine, prelude::BASE64_STANDARD};
use url::{Host, Url};

use super::{provider_list::PROVIDERS, providers::Client};

pub struct Settings {
    pub database_url: String,
    /// `https://app.example.com`: an origin, with no slash at the end.
    pub url: String,
    pub confirm_email: bool,
    pub mail: Option<Mail>,
    /// The providers that are on.
    pub clients: Vec<Client>,
    pub trusted_proxies: usize,
    pub token: Option<Token>,
}

pub enum Mail {
    /// Printed, on your own machine.
    Terminal,
    Smtp(Smtp),
}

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
        let clients = clients(given_url.as_deref().is_some_and(|url| url.starts_with("https:")))?;

        let url = match given_url {
            Some(url) => own_url(&url)?,
            None if smtp.is_none() && clients.is_empty() => {
                // As browsers write it: without the port when that is 80.
                let own = Url::parse(&format!("http://localhost:{}", port()?)).map_err(|error| error.to_string())?;
                own.origin().ascii_serialization()
            }
            None => return Err("AUTH_URL is missing: where people open the app, like https://app.example.com".into()),
        };

        let (confirm_email, mail) = match get("AUTH_CONFIRM_EMAIL")?.as_deref().unwrap_or("on") {
            "on" if smtp.is_none() => {
                return Err("SMTP_HOST is missing, so nobody could confirm their email. Set SMTP_HOST and SMTP_FROM, \
                            or set AUTH_CONFIRM_EMAIL=off to let people in without confirming"
                    .into());
            }
            "on" => (true, smtp.map(Mail::Smtp)),
            "off" => (false, smtp.map(Mail::Smtp)),
            "terminal" if smtp.is_some() => {
                return Err("AUTH_CONFIRM_EMAIL is terminal, but SMTP_HOST is set too: choose one".into());
            }
            "terminal" if url.starts_with("https:") => {
                return Err("AUTH_CONFIRM_EMAIL can only be terminal on your own machine, with an http: AUTH_URL".into());
            }
            "terminal" => (true, Some(Mail::Terminal)),
            _ => return Err("AUTH_CONFIRM_EMAIL must be on, off or terminal".into()),
        };

        let trusted_proxies = match get("AUTH_TRUSTED_PROXIES")? {
            Some(count) => whole_number(&count).ok_or("AUTH_TRUSTED_PROXIES must be a whole number, 0 or more")?,
            None => 0,
        };

        Ok(Settings { database_url, url, confirm_email, mail, clients, trusted_proxies, token: token()? })
    }

    pub fn client(&self, provider: &str) -> Option<&Client> {
        self.clients.iter().find(|client| client.provider.name == provider)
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

/// A variable's value. An empty one counts as not set.
fn get(name: &str) -> Result<Option<String>, String> {
    match env::var(name) {
        Ok(value) => Ok(Some(value).filter(|value| !value.is_empty())),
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

fn smtp() -> Result<Option<Smtp>, String> {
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
    Ok(Some(Smtp { host, port, tls, from, login }))
}

fn clients(on_https: bool) -> Result<Vec<Client>, String> {
    let mut clients = Vec::new();
    for provider in PROVIDERS {
        let mut pretend = Vec::new();
        for var in provider.pretend_vars() {
            if let Some(origin) = pretend_origin(var)? {
                if on_https {
                    return Err(format!("{var} is for tests, and can't be used when AUTH_URL is https"));
                }
                pretend.push((var, origin));
            }
        }
        if let Some((id, secret)) = pair(provider.id_var, provider.secret_var)? {
            clients.push(Client { provider, id, secret, pretend });
        }
    }
    Ok(clients)
}

/// Where a test's provider is. Only ever on this machine.
fn pretend_origin(name: &str) -> Result<Option<String>, String> {
    let Some(value) = get(name)? else { return Ok(None) };
    if !Url::parse(&value).is_ok_and(|url| is_this_machine(&url)) {
        return Err(format!("{name} is for tests, and may only point at this machine"));
    }
    Ok(Some(value.trim_end_matches('/').to_owned()))
}

fn token() -> Result<Option<Token>, String> {
    let Some((key, audience)) = pair("AUTH_TOKEN_KEY", "AUTH_TOKEN_AUDIENCE")? else { return Ok(None) };
    let seed = BASE64_STANDARD.decode(key.trim()).ok().and_then(|bytes| bytes.try_into().ok());
    let seed = seed.ok_or("AUTH_TOKEN_KEY must be 32 bytes in base64: openssl rand -base64 32")?;
    Ok(Some(Token { seed, audience }))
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
