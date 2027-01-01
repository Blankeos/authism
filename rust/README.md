# Authism in Rust

axum for the routes and sqlx for the database. [The page in the docs](../docs/rust.md) says how to take it into an app.

```sh
export DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off
cargo run -- setup      # makes the tables
cargo run               # http://localhost:3000/sign-up
```

To check it, from `rust`:

```sh
cargo build --release
(cd ../suite && AUTHISM_CMD=../rust/target/release/authism AUTHISM_ORGANIZATIONS=on bun run.ts)
bun breaks.ts           # breaks the code on purpose, and checks that a test fails each time
```
