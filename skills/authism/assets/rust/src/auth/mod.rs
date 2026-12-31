//! Sign-up, sign-in and everything around them. Merge [`routes`] into your app, on the same origin as
//! your pages, and put [`guard`] around your own endpoints.
//!
//! What it does and why is in the spec (references/spec.md); each file says which part it holds.

mod accounts;
mod db;
mod jwt;
mod limits;
mod links;
mod mail;
mod organizations;
mod password;
mod provider_data;
mod providers;
mod refusal;
mod routes_account;
mod routes_apps;
mod routes_codes;
mod routes_email;
mod routes_organizations;
mod routes_providers;
mod secrets;
mod sessions;
mod settings;
mod visit;
mod words;

use std::{
    ops::Deref,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Json, Router,
    http::{HeaderValue, header::CACHE_CONTROL},
    middleware::{from_fn, from_fn_with_state, map_response},
    response::Response,
    routing::{any, delete, get, post},
};
use serde_json::{Value, json};
use tokio::task::JoinSet;

pub use db::Level;
#[allow(unused_imports)] // for your own endpoints
pub use organizations::{Membership, Role};
pub use refusal::Refusal;
#[allow(unused_imports)] // for your own endpoints
pub use sessions::{Fresh, SignedIn};
pub use settings::port;
pub use visit::guard;

/// Everything the auth needs. Cloning it is cheap: all clones are the same one.
#[derive(Clone)]
pub struct Auth(Arc<Inside>);

pub struct Inside {
    settings: settings::Settings,
    db: db::Db,
    passwords: password::Passwords,
    mailer: Option<mail::Mailer>,
    http: reqwest::Client,
    signer: Option<jwt::Signer>,
    /// Mails on their way, and requests that are being answered.
    jobs: Mutex<JoinSet<()>>,
}

impl Deref for Auth {
    type Target = Inside;

    fn deref(&self) -> &Inside {
        &self.0
    }
}

impl Auth {
    /// Reads the environment, connects, and starts the hourly cleanup. The error is one line that
    /// names what to fix.
    pub async fn from_env() -> Result<Self, String> {
        let settings = settings::Settings::from_env()?;
        let mailer = settings.mail.as_ref().map(mail::Mailer::new).transpose()?;
        let signer = settings.token.as_ref().map(|token| jwt::Signer::new(token, &settings.url)).transpose()?;
        let passwords = password::Passwords::new()?;
        let http = providers::http_client()?;
        let db = db::Db::connect(&settings.database_url)
            .await
            .map_err(|error| format!("The database in DATABASE_URL doesn't answer: {error}"))?;
        db.delete_expired(settings.organizations)
            .await
            .map_err(|error| format!("The tables in DATABASE_URL aren't there yet: {error}"))?;
        if !settings.confirm_email {
            refusal::log("AUTH_CONFIRM_EMAIL is off: people get in without proving their email.");
        }
        let auth = Auth(Arc::new(Inside { settings, db, passwords, mailer, http, signer, jobs: Mutex::default() }));
        tokio::spawn(auth.clone().clean_up());
        Ok(auth)
    }

    /// The connection, for your own tables.
    #[allow(dead_code)]
    pub fn pool(&self) -> &sqlx::AnyPool {
        self.db.pool()
    }

    async fn clean_up(self) {
        loop {
            tokio::time::sleep(Duration::from_secs(60 * 60)).await;
            if let Err(error) = self.db.delete_expired(self.settings.organizations).await {
                refusal::log(format_args!("cleanup: {error}"));
            }
        }
    }
}

/// Makes the tables that aren't there yet, from the files in `schema`: those of level 2 only when
/// `AUTH_ORGANIZATIONS` is on. For an app that has no migrations. `false` when they were all there already.
pub async fn make_tables(sign_in: Level, organizations: Level) -> Result<bool, String> {
    let organizations = if settings::organizations()? { Some(organizations) } else { None };
    let made = db::make_tables(&settings::database_url()?, sign_in, organizations).await;
    made.map_err(|error| format!("The tables in DATABASE_URL: {error}"))
}

impl Auth {
    /// Whether they have to confirm their email before they get a session.
    fn must_prove(&self, user: &db::User) -> bool {
        self.settings.confirm_email && user.is_unproven()
    }

    fn need_mail(&self) -> Result<(), Refusal> {
        if self.mailer.is_some() { Ok(()) } else { Err(Refusal::MethodOff) }
    }
}

type Answer = Result<Json<Value>, Refusal>;

fn ok() -> Json<Value> {
    Json(json!({ "ok": true }))
}

/// Everything under `/auth`: `Router::new().merge(auth::routes(auth))`.
pub fn routes<S: Clone + Send + Sync + 'static>(auth: Auth) -> Router<S> {
    use {
        routes_account as account, routes_apps as apps, routes_codes as codes, routes_email as email,
        routes_organizations as organizations, routes_providers as providers,
    };

    let inside = Router::new()
        .route("/methods", get(account::methods))
        .route("/", get(account::session))
        .route("/sign-up", post(email::sign_up))
        .route("/sign-up/finish", post(email::finish_sign_up))
        .route("/sign-in", post(email::sign_in))
        .route("/sign-in/code", post(codes::ask))
        .route("/sign-in/code/finish", post(codes::finish))
        // HEAD is only a look, and must not use a visit up.
        .route("/sign-in/{provider}", get(providers::start).head(not_found))
        .route("/sign-in/{provider}/callback", get(providers::callback).head(not_found))
        .route("/sign-in/token", post(apps::sign_in))
        .route("/sign-out", post(account::sign_out))
        .route("/reset-password", post(email::reset))
        .route("/reset-password/finish", post(email::finish_reset))
        .route("/link", post(email::look_at_link))
        .route("/sessions", get(account::sessions).delete(account::end_all_sessions))
        .route("/sessions/{id}", delete(account::end_session))
        .route("/password", post(account::change_password))
        .route("/email", post(account::change_email))
        .route("/email/finish", post(account::finish_change_email))
        .route("/user", delete(account::delete_user))
        .route(
            "/providers/{provider}",
            get(providers::start_app_link).head(not_found).post(providers::start_link).delete(account::unlink),
        )
        .route("/providers/{provider}/finish", post(apps::finish_link))
        .route("/organizations", get(organizations::list).post(organizations::create))
        .route(
            "/organizations/{id}",
            get(organizations::look).post(organizations::rename).delete(organizations::delete),
        )
        .route("/organizations/{id}/members", get(organizations::members))
        .route("/organizations/{id}/members/{user}", post(organizations::change_role).delete(organizations::remove))
        .route("/organizations/{id}/invitations", get(organizations::invitations).post(organizations::invite))
        .route("/organizations/{id}/invitations/{invitation}", delete(organizations::take_back))
        .route("/invitation", post(organizations::look_at_invitation))
        .route("/invitation/finish", post(organizations::accept))
        .route("/token", post(account::token))
        .route("/keys", get(account::keys))
        .fallback(not_found)
        .method_not_allowed_fallback(not_found);
    Router::new()
        .nest("/auth", inside)
        .route("/auth/", any(not_found)) // `nest` leaves this one out
        .layer(from_fn_with_state(auth.clone(), organizations::only_when_on))
        .layer(from_fn(visit::read_body))
        .layer(from_fn_with_state(auth.clone(), guard))
        .layer(from_fn_with_state(auth, providers::form_back)) // outside the guard: it comes from another site
        .layer(map_response(never_stored))
}

async fn not_found() -> Refusal {
    Refusal::NotFound
}

async fn never_stored(mut response: Response) -> Response {
    response.headers_mut().entry(CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    response
}
