# Authism in Rust

Code to copy into your app and own. It uses axum and sqlx, and does what [SPEC.md](../SPEC.md) says.

## Try it

```sh
export DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off
cargo run -- setup      # makes the tables
cargo run               # http://localhost:3000
```

`off` means people get in without proving their email. To see the mails instead, use `AUTH_CONFIRM_EMAIL=terminal`: they are printed. The other settings are in [SPEC.md](../SPEC.md#settings).

## Take it into your app

1. Copy `src/auth/` and the dependencies in `Cargo.toml` that you don't have yet. Copy `data/common-passwords.txt` too, and fix the path to it in `words.rs`. Delete `make_tables` in `mod.rs` and `db.rs`: that is for trying things out.
2. Add the tables in [`schema`](../schema) to your migrations.
3. Mount it, and put the same guard around your own endpoints:

```rust
let auth = Auth::from_env().await?;
let api = Router::new().route("/hello", get(hello)).layer(from_fn_with_state(auth.clone(), auth::guard));
let app = Router::new().merge(auth::routes(auth.clone())).nest("/api", api);
axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await?;
auth.finish().await; // mails on their way; main.rs shows how to stop

async fn hello(person: SignedIn) -> String {
    format!("Hello, {}", person.user.email)
}
```

`SignedIn` refuses everyone else. `Fresh` also wants a sign-in from the last ten minutes: use it for what a stolen session must not do. Without `guard` they answer 500, never yes.

Only SQLite or only PostgreSQL? Swap `AnyPool` for that pool in `db.rs`, and drop the other feature.

## Where things are

| | |
|---|---|
| `mod.rs` | Starts it, and lists every path |
| `visit.rs` | Where a request comes from, its cookies, its body |
| `sessions.rs` | Who is signed in |
| `routes_email.rs`, `routes_account.rs`, `routes_providers.rs` | The endpoints |
| `provider_list.rs`, `providers.rs` | The providers as data, and the one engine that talks to them |
| `links.rs`, `mail.rs` | Links that work once, and the mails they go in |
| `password.rs`, `limits.rs`, `words.rs` | Hashing, counting guesses, and rules for what people type |
| `jwt.rs` | Tokens for other services |

## Host it

- Put a proxy with TLS and time limits in front, and set `AUTH_TRUSTED_PROXIES`. `axum::serve` waits for slow clients as long as they like.
- The system's root certificates must be there. A small container image may need the package `ca-certificates`.

## Check it

```sh
cargo build --release
cd ../suite && bun install
AUTHISM_CMD="../rust/target/release/authism" AUTHISM_DIR=. bun run.ts

cd ../rust && bun breaks.ts     # breaks the code on purpose, and checks that a test fails each time
```
