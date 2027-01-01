---
title: Blood
description: Blood with its own web server and database drivers, for SQLite and PostgreSQL.
---

**You can build this with the web server and the database package you like. We just chose Blood's own `http` and `sql`, with libsodium, libcurl and OpenSSL.** The spec is what matters. For others, change only the lines that touch them, and [run the tests](/testing).

[Blood](https://github.com/anomalyco/blood) 0.0.26, with its `http` and `sql` packages. Works with SQLite and PostgreSQL. No auth library. It was only tried on macOS.

Blood says its own crypto and TLS are early and unaudited, so a little C hands that work to others: [libsodium](https://doc.libsodium.org) hashes and signs, libcurl talks to providers and mail servers, and OpenSSL signs the client secret Apple wants.

## Install

Copy [`blood/src`](https://github.com/Blankeos/authism/tree/main/blood/src) and [`blood/native`](https://github.com/Blankeos/authism/tree/main/blood/native) into the app, and what [`package.blood`](https://github.com/Blankeos/authism/blob/main/blood/package.blood) asks for: its `ffi`, `deps` and `grants`. macOS has libcurl already. The other two:

```sh
brew install libsodium openssl
```

`native/files.c` puts the provider list and the common passwords into the program. The list, `native/providers.json`, starts with every provider: keep [the ones you chose](/add#which-providers), or `{}` for none, and build again.

## Make the tables

Add `1-sign-in.sql` from [`schema`](https://github.com/Blankeos/authism/tree/main/schema) for your database to the app's migrations, or load it by hand, and `2-organizations.sql` when you want [organizations](/spec/organizations). These two settings are enough to start, and [what you lose with `off`](/spec/unconfirmed) is worth knowing:

```sh
sqlite3 app.db < schema/sqlite/1-sign-in.sql
export DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off
```

The code reads only the environment, never a `.env` file by itself.

## Mount it

[`main.blood`](https://github.com/Blankeos/authism/blob/main/blood/src/main.blood) is a whole small server. Start from it, because the auth needs all of its layers. A worker takes each request to a task that holds the database, so a slow provider doesn't hold up the rest.

For endpoints of your own, let their paths through in `Work.handle`:

```blood title="src/main.blood"
if path == "/auth" || path.starts_with("/auth/") || path.starts_with("/api/") { return .Reply(Desk.ask(req.clone(), Peers.of(meta.conn_id))) }
```

Then add them to `route`:

```blood title="src/auth.blood"
"GET /api/hello" => hello(s, v, mut cookies)?,
```

```blood title="src/hello.blood"
namespace authism

@derive(std.Json) priv struct Hello { hello: str }

pub fn hello(s: Settings, v: Visit, mut cookies: Cookies) -> http.Response needs { sql.Db, Native, std.sys.Clock } fails { No, sql.Error } {
    let who = need_user(s, v, mut cookies)?
    http.Response.json(200, Hello { hello: who.user.name ?? "you" })
}
```

By then another site's request is refused, and `v` holds the body. Replace the demo's pages, `PAGES` in `main.blood`, with your own.

## Your own tables

Point them at `auth_user.id`, a text column, and use the same `sql.Db`:

```blood
// CREATE TABLE note (
//   id      TEXT PRIMARY KEY,
//   user_id TEXT NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
//   text    TEXT NOT NULL
// )
pub fn notes_of(user_id: str) -> Vec<str> needs { sql.Db } fails { sql.Error } {
    sql.column<str>(sql"SELECT text FROM note WHERE user_id = $user_id")?
}
```

Take the user's id from `need_user`, never from the request. `user.email` is `None` for someone whose provider told no proven address, and it is proven when `email_confirmed_at` is `Some`. Send the browser what `view_user` makes of a `User`.

## What it gives you

| | |
|---|---|
| `answer(s, req, peer)` | Every route under `/auth` |
| `need_user(s, v, mut cookies)` | `Current { user, session }`, or answers `401 signed_out` |
| `need_fresh_user(…)` | The same, only if they signed in within the last 10 minutes |
| `current(…)` | The same, or `None` |
| `need_member(s, v, id, .Admin, mut cookies)` | `Member { who, id, name, created_at, role }`, or answers `404 not_found` to whoever isn't in that organization and `403 not_allowed` below that role. `.Member` lets any member through |
| `v.text("name")` | A field of the body that must be there. `maybe_text` for one that may be missing |
| `fail No { why: .NotFound }` | A refusal, as the [spec](/spec/requests) words it |

## Where things are

| File | |
|---|---|
| `auth.blood` | The routes |
| `accounts.blood` | What people do with an email and a password |
| `ways.blood` | What signs a user in: their password and providers |
| `sessions.blood` `links.blood` `codes.blood` `limits.blood` | Sessions and cookies, mailed links and codes, counting |
| `providers.blood` `exchange.blood` | Signing in with a provider, and following `providers.json` |
| `apps.blood` | How a phone app gets its session after a provider |
| `organizations.blood` | Members, roles, invitations |
| `words.blood` `secrets.blood` | What a good email and password are, and hashing |
| `requests.blood` `settings.blood` | Checks on every request, the environment |
| `mail.blood` | The mails. Change the words here |
| `desk.blood` `peers.blood` | Two things Blood's web server doesn't do yet: giving a worker the database, and telling who is connected |
| `native/` | The C |

## Test it

Build the app, put an `authism.json` in its folder, and run [the tests](/testing) there. Name only what your app has:

```json title="authism.json"
{
  "version": "0.1.0",
  "start": "./server",
  "providers": ["google"]
}
```

```sh
blood build authism.main -o server
npx github:Blankeos/authism test
```

Write the file by hand. `authism init` starts the app on a database without tables, and this one stops then.

## Host it

- **Keep PostgreSQL on a private network.** Its driver is the one place that uses Blood's own crypto and TLS. With SQLite nothing does.
- Put a proxy with HTTPS in front, and set `AUTH_TRUSTED_PROXIES`.
- An error such as an index out of range ends a Blood program. Run it under something that starts it again.
- Stop it with `SIGTERM`. It answers the requests it has and sends the mails that wait, for 10 seconds at most each.
- A body that stops arriving is given up after 10 seconds, but one that arrives a byte at a time only after 60. A proxy that reads whole bodies first takes care of that.
