//! A small app around the auth: its pages, one endpoint of its own, and `/auth`.

mod auth;

use std::{env, error::Error, net::SocketAddr};

use auth::{Auth, SignedIn};
use axum::{
    Json, Router,
    http::header,
    middleware::from_fn_with_state,
    response::{Html, IntoResponse},
    routing::get,
};
use serde_json::{Value, json};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn Error>> {
    if env::args().nth(1).as_deref() == Some("setup") {
        auth::make_tables().await?;
        println!("The tables are there.");
        return Ok(());
    }
    let auth = Auth::from_env().await?;

    // Your own endpoints use the same guard, and ask for `SignedIn` or `Fresh`.
    let api = Router::new().route("/hello", get(hello)).layer(from_fn_with_state(auth.clone(), auth::guard));
    let app = Router::new().nest("/auth", auth::routes(auth)).nest("/api", api).fallback(get(page));

    let host = env::var("HOST").ok().filter(|host| !host.is_empty()).unwrap_or("127.0.0.1".into());
    let listener = TcpListener::bind((host.as_str(), auth::port()?)).await?;
    println!("Listening on http://{}", listener.local_addr()?);
    // The connection's address goes along: without it everyone would share one limit.
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await?;
    Ok(())
}

async fn hello(person: SignedIn) -> Json<Value> {
    Json(json!({ "hello": person.user.email }))
}

/// Every page an app needs, in one plain file. Bring your own instead.
async fn page() -> impl IntoResponse {
    let policy = "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; \
                  form-action 'self'; frame-ancestors 'none'";
    let headers = [
        (header::CONTENT_SECURITY_POLICY, policy),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    (headers, Html(include_str!("../../example/index.html")))
}
