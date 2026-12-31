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

If the app has migrations, add the [`schema`](https://github.com/Blankeos/authism/tree/main/schema) file for its database as one. If not, copy both files to `schema/`: the program below makes the tables with `cargo run -- setup`. Call `make_tables` at every start instead, and `cargo run` stays the only command: it leaves tables that are there alone.

## Mount it

```rust title="src/main.rs"
mod auth;

use std::{error::Error, net::SocketAddr};

use auth::{Auth, SignedIn};
use axum::{Router, middleware::from_fn_with_state, routing::get};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    if std::env::args().nth(1).as_deref() == Some("setup") {
        auth::make_tables(include_str!("../schema/sqlite.sql"), include_str!("../schema/postgres.sql")).await?;
        return Ok(());
    }
    let auth = Auth::from_env().await?;

    // Your own endpoints use the same guard.
    let api = Router::new().route("/hello", get(hello)).layer(from_fn_with_state(auth.clone(), auth::guard));
    let app = Router::new().merge(auth::routes(auth)).nest("/api", api);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", auth::port()?)).await?;
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await?;
    Ok(())
}

async fn hello(person: SignedIn) -> String {
    format!("Hello, {}", person.user.email.as_deref().unwrap_or("you"))
}
```

Keep `into_make_service_with_connect_info`: it is how the limits tell people apart. Without it every answer is a 500.

Mails go out after the answer. To not lose the last ones when a new version replaces the old, stop as [`main.rs`](https://github.com/Blankeos/authism/blob/main/rust/src/main.rs) does and call `auth.finish()`.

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

`person.user` is the row of `auth_user`. Never send it to the browser whole, because it holds `password_hash`. Its email is proven when `email_confirmed_at` is `Some`, and is `None` for someone who came with a provider that proves none.

`guard` doesn't look at the body. Check what your own endpoints get.

## What it gives you

| From `auth` | |
|---|---|
| `routes(auth)` | Every route under `/auth` |
| `guard` | Refuses changes that another site asks for, and makes the next two work |
| `SignedIn` | As an argument: `user` and `session`, or answers `401 signed_out` |
| `Fresh` | The same, only if they signed in within the last 10 minutes |
| `Refusal` | The error of every endpoint. A database error becomes a 500 and a line in the log |
| `auth.pool()` | The connection |
| `auth.finish()` | Waits up to 10 seconds for mails and requests on their way |

## Where things are

| File | |
|---|---|
| `routes_*.rs` | The endpoints |
| `sessions.rs` `links.rs` `limits.rs` | Sessions and cookies, mailed links, counting |
| `provider_data.rs` `providers.rs` | The types of `providers.json`, and following it |
| `words.rs` `password.rs` | What a good email and password are, and hashing |
| `visit.rs` `settings.rs` `db.rs` | Checks on every request, the environment, the tables |
| `mail.rs` | The mails. Change the words here |

## Host it

- Put a proxy with TLS and time limits in front: `axum::serve` waits for slow headers as long as they take. Let it wait 30 seconds for an answer: coming back from a provider may take 25.
- The system's root certificates must be there. A small container image may need `ca-certificates`.
