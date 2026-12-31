# Authism in Blood

The rules in [SPEC.md](../SPEC.md), written in [Blood](https://github.com/anomalyco/blood) 0.0.26, on SQLite or PostgreSQL.

## Run it

You need Blood, libsodium (`brew install libsodium`), libcurl (macOS has it) and a database with the tables from [`schema`](../schema).

```sh
cd blood
sqlite3 app.db < ../schema/sqlite.sql
blood build authism.main -o authism
DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off ./authism
```

Open http://localhost:3000/sign-up. For PostgreSQL, load `../schema/postgres.sql` and set `DATABASE_URL=postgres://…`.

## Put it in your app

1. Copy `src/`, `native/` and what `package.blood` asks for. `native/files.c` puts the list of common passwords and the demo page into the program: fix the two paths, and drop the page when you have your own.
2. `main.blood` is a whole small server. Keep its layers, and add your routes beside `/auth`.
3. In your own endpoints: `read_visit` refuses other sites and odd bodies, `need_user` says who is asking, and `need_fresh_user` is for the dangerous ones.
4. Another provider is another entry in `catalog.blood`.
5. Run [the suite](../suite/README.md) against your app.

| | |
|---|---|
| `auth.blood` | The routes |
| `requests.blood`, `limits.blood` | What is refused before anything else |
| `accounts.blood`, `sessions.blood`, `links.blood`, `providers.blood`, `tokens.blood` | The rules |
| `secrets.blood` | Hashes, random tokens, password rules |
| `desk.blood`, `peers.blood` | Two things Blood's web server doesn't do yet |
| `native/` | The C that calls libsodium and libcurl |

## What to know first

- Blood's own crypto and TLS say they are early and unaudited, so this uses neither: Argon2id, SHA-256, Ed25519 and random bytes come from libsodium, and HTTPS and mail go through libcurl.
- **PostgreSQL is the exception.** Blood's driver signs in to it, and encrypts the connection, with Blood's own. Keep the database on a private network, or use SQLite.
- Put a proxy with HTTPS in front, and set `AUTH_TRUSTED_PROXIES`.
- A trap in Blood, such as an index out of range, ends the whole program. Run it under something that starts it again.

## Check it

```sh
cd ../suite && bun install
AUTHISM_CMD=../blood/authism AUTHISM_DIR=../blood bun run.ts
cd ../blood && bun breaks.ts     # does the suite notice flaws?
```
