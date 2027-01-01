---
title: Rust
description: Rust with axum and sqlx, for PostgreSQL and SQLite.
---

**You can build this with the web framework and the database library you like. We just chose axum and sqlx.** The spec is what matters. In an app that uses others, copy the folder, change only the lines that touch them, and [run the tests](/testing).

[axum](https://docs.rs/axum) for the routes and [sqlx](https://docs.rs/sqlx) for the database. Works with PostgreSQL and SQLite, on Linux and macOS. No auth or session crate.

## Install

Copy [`rust/src/auth`](https://github.com/Blankeos/authism/tree/main/rust/src/auth) to `src/auth`, then add the `[dependencies]` of its [`Cargo.toml`](https://github.com/Blankeos/authism/blob/main/rust/Cargo.toml) that you don't have, and its two `[profile.dev.package…]` parts: without them, each sign-in is slow in a debug build. The code is for edition 2024: set `edition = "2024"` in the app's `Cargo.toml` too.

## Make the tables

First the settings. These two are enough to start, and [what you lose with `off`](/spec/unconfirmed) is worth knowing:

```sh
export DATABASE_URL=file:app.db
export AUTH_CONFIRM_EMAIL=off
```

The code reads only the environment. To keep the settings in a `.env`, load it first thing in `main`, before the setup below: `dotenvy::dotenv().ok();`, with the `dotenvy` crate.

If the app has migrations, add `1-sign-in.sql` from [`schema`](https://github.com/Blankeos/authism/tree/main/schema) for its database as one, and `2-organizations.sql` when you want [organizations](/spec/organizations). If not, copy the `schema` folder: the program below makes the tables with `cargo run -- setup`, and those of the second file only with `AUTH_ORGANIZATIONS=on`. Call `make_tables` at every start instead, and `cargo run` stays the only command: it leaves tables that are there alone.

## Mount it

```rust title="src/main.rs"
mod auth;

use std::{error::Error, net::SocketAddr, time::Duration};

use auth::{Auth, Level, SignedIn};
use axum::{Router, middleware::from_fn_with_state, routing::get};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    if std::env::args().nth(1).as_deref() == Some("setup") {
        let sign_in = Level {
            sqlite: include_str!("../schema/sqlite/1-sign-in.sql"),
            postgres: include_str!("../schema/postgres/1-sign-in.sql"),
        };
        let organizations = Level {
            sqlite: include_str!("../schema/sqlite/2-organizations.sql"),
            postgres: include_str!("../schema/postgres/2-organizations.sql"),
        };
        auth::make_tables(sign_in, organizations).await?;
        return Ok(());
    }
    let auth = Auth::from_env().await?;

    // Your own endpoints use the same guard, for pages and for phone apps.
    let api = Router::new().route("/hello", get(hello)).layer(from_fn_with_state(auth.clone(), auth::guard));
    let app = Router::new().merge(auth::routes(auth.clone())).nest("/api", api);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", auth::port()?)).await?;
    let server = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>());
    tokio::select! {
        ended = server.with_graceful_shutdown(asked_to_stop()) => ended?,
        () = async {
            asked_to_stop().await;
            tokio::time::sleep(Duration::from_secs(10)).await; // for requests that are under way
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

async fn hello(person: SignedIn) -> String {
    format!("Hello, {}", person.user.email.as_deref().unwrap_or("you"))
}
```

Keep `into_make_service_with_connect_info`: it is how the limits tell people apart. Without it every answer is a 500.

Mails go out after the answer. Keep the part that waits to stop, and `auth.finish()`: without them the last mails are lost when a new version replaces the old.

## Test it

```sh
cargo build --release
npx github:Blankeos/authism test --start "./target/release/your-app"
```

It says what a stranger could do, if anything. [Say which providers you have](/testing#the-config), and whether you use organizations or a phone app: only those are checked.

## Your own tables

Point them at `auth_user.id`, a text column, and use the same connection:

```rust
// CREATE TABLE note (
//   id      TEXT PRIMARY KEY,
//   user_id TEXT NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
//   text    TEXT NOT NULL
// )
async fn notes(person: SignedIn, State(auth): State<Auth>) -> Result<Json<Vec<String>>, Refusal> {
    let notes = sqlx::query_scalar("SELECT text FROM note WHERE user_id = $1")
        .bind(&person.user.id)
        .fetch_all(auth.pool())
        .await?;
    Ok(Json(notes))
}
```

Take the user's id from `SignedIn`, never from the request. An app with its own pool can keep it, to the same database. On SQLite, set `foreign_keys` and `busy_timeout` on that one too: without the first, deleting an account leaves its rows behind.

`person.user` is the row of `auth_user`. Pick what you send to the browser from it. Its email is proven when `email_confirmed_at` is `Some`, and is `None` for someone who came with a provider that proves none.

**What belongs to an organization** names it in its path, and asks each time whether the person is in it:

```rust
// .route("/organizations/{id}/projects", get(projects))
async fn projects(Path(id): Path<String>, person: SignedIn, State(auth): State<Auth>) -> Result<String, Refusal> {
    let organization = auth.member(&person, &id, Role::Admin).await?;
    Ok(format!("The projects of {}", organization.name))
}
```

`guard` doesn't look at the body. Check what your own endpoints get.

## What it gives you

| From `auth` | |
|---|---|
| `routes(auth)` | Every route under `/auth` |
| `guard` | Refuses changes that another site asks for, tells [phone apps](/spec/apps) from pages, and makes the next two work |
| `SignedIn` | As an argument: `user` and `session`, or answers `401 signed_out` |
| `Fresh` | The same, only if they signed in within the last 10 minutes |
| `auth.member(&person, &id, Role::Admin)` | The organization and their role in it, or answers `404 not_found` to whoever isn't in it and `403 not_allowed` below that role. `Role::Member` for anyone in it |
| `Refusal` | The error of every endpoint. A database error becomes a 500 and a line in the log |
| `auth.pool()` | The connection |
| `auth.finish()` | Waits up to 10 seconds for mails and requests on their way |

## Where things are

| File | |
|---|---|
| `routes_*.rs` | The endpoints |
| `sessions.rs` `links.rs` `limits.rs` | Sessions and cookies, mailed links, counting |
| `accounts.rs` | What signs a user in: their password and providers |
| `organizations.rs` | Members, roles, invitations |
| `provider_data.rs` `providers.rs` | The types of `providers.json`, and following it |
| `words.rs` `password.rs` | What a good email and password are, and hashing |
| `visit.rs` `settings.rs` `db.rs` | Checks on every request, the environment, the connection |
| `mail.rs` | The mails. Change the words here |

## Host it

- Put a proxy with TLS and time limits in front: `axum::serve` waits for slow headers as long as they take. Let it wait 30 seconds for an answer: coming back from a provider may take 25.
- The system's root certificates must be there. A small container image may need `ca-certificates`.
