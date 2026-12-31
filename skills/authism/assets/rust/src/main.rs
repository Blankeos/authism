//! A small app around the auth: its pages, one endpoint of its own, and `/auth`.

mod auth;

use std::{env, error::Error, net::SocketAddr, sync::Arc, time::Duration};

use auth::{Auth, Level, SignedIn};
use axum::{
    Json, Router,
    http::{StatusCode, Uri, header},
    middleware::from_fn_with_state,
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use tokio::{net::TcpListener, sync::Notify, time::sleep};

const PAGES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../demo/site");

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn Error>> {
    if env::args().nth(1).as_deref() == Some("setup") {
        let sign_in = Level {
            sqlite: include_str!("../../schema/sqlite/1-sign-in.sql"),
            postgres: include_str!("../../schema/postgres/1-sign-in.sql"),
        };
        let organizations = Level {
            sqlite: include_str!("../../schema/sqlite/2-organizations.sql"),
            postgres: include_str!("../../schema/postgres/2-organizations.sql"),
        };
        println!(
            "{}",
            if auth::make_tables(sign_in, organizations).await? {
                "The tables are made."
            } else {
                "The tables are already there."
            }
        );
        return Ok(());
    }
    let auth = Auth::from_env().await?;

    // Your own endpoints use the same guard, and ask for `SignedIn` or `Fresh`.
    let api = Router::new().route("/hello", get(hello)).layer(from_fn_with_state(auth.clone(), auth::guard));
    let app = Router::new().merge(auth::routes(auth.clone())).nest("/api", api).fallback(get(page));

    let host = env::var("HOST")
        .ok()
        .map(|host| host.trim().to_owned())
        .filter(|host| !host.is_empty())
        .unwrap_or("127.0.0.1".into());
    let listener = TcpListener::bind((host.as_str(), auth::port()?)).await?;
    println!("Listening on http://{}", listener.local_addr()?);
    // The connection's address goes along: without it everyone would share one limit.
    let server = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>());
    let stop = Arc::new(Notify::new());
    let stopping = stop.clone();
    tokio::select! {
        ended = server.with_graceful_shutdown(async move { stopping.notified().await }) => ended?,
        () = async {
            asked_to_stop().await;
            stop.notify_one();
            sleep(Duration::from_secs(10)).await; // for requests that are under way
        } => {}
    }
    auth.finish().await;
    Ok(())
}

/// Ctrl-C, or what a host sends before a new version.
async fn asked_to_stop() {
    use tokio::signal::{ctrl_c, unix};

    let mut terminate = unix::signal(unix::SignalKind::terminate()).expect("no signals on this system");
    tokio::select! {
        _ = ctrl_c() => {}
        _ = terminate.recv() => {}
    }
}

async fn hello(person: SignedIn) -> Json<Value> {
    Json(json!({ "hello": person.user.email }))
}

/// The pages are plain files. Whatever isn't one of them is a page's address, and app.js knows which.
async fn page(address: Uri) -> Response {
    let (file, kind) = match address.path() {
        "/app.js" => ("app.js", "text/javascript; charset=utf-8"),
        "/style.css" => ("style.css", "text/css; charset=utf-8"),
        "/figtree-400.woff2" => ("figtree-400.woff2", "font/woff2"),
        "/figtree-700.woff2" => ("figtree-700.woff2", "font/woff2"),
        _ => ("index.html", "text/html; charset=utf-8"),
    };
    let Ok(content) = tokio::fs::read(format!("{PAGES}/{file}")).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let policy =
        "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
    let headers = [
        (header::CONTENT_TYPE, kind),
        (header::CONTENT_SECURITY_POLICY, policy),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    (headers, content).into_response()
}
