---
title: JavaScript
description: TypeScript on Bun, with Hono and Kysely, for PostgreSQL and SQLite.
---

TypeScript on [Bun](https://bun.sh), with Hono for the routes and Kysely for the database. Works with PostgreSQL and SQLite. No build step, and no frontend framework.

## Install

Copy [`javascript/src/auth`](https://github.com/Blankeos/authism/tree/main/javascript/src/auth) to `src/auth`, then:

```sh
bun add hono kysely kysely-postgres-js postgres nodemailer @node-rs/argon2
bun add -d @types/bun @types/nodemailer
```

TypeScript needs `"module": "esnext"` and `"moduleResolution": "bundler"`.

## Make the tables

First the settings, in a `.env` that stays out of git. These two are enough to start, and [what you lose with `off`](/spec/unconfirmed) is worth knowing:

```sh title=".env"
DATABASE_URL=file:app.db
AUTH_CONFIRM_EMAIL=off
```

If the app has migrations, add `1-sign-in.sql` from [`schema`](https://github.com/Blankeos/authism/tree/main/schema) for its database as one, and `2-organizations.sql` when you want [organizations](/spec/organizations). If not, copy the `schema` folder and [`setup.ts`](https://github.com/Blankeos/authism/blob/main/javascript/src/setup.ts) to `src/setup.ts`, then:

```sh
bun src/setup.ts schema
```

It makes what isn't there yet, and the second file only with `AUTH_ORGANIZATIONS=on`.

## Mount it

```ts title="src/server.ts"
import { Hono } from "hono"
import { type Env, answerError, auth, finish, needUser, sameSiteOnly } from "./auth"

const app = new Hono<Env>()
app.onError(answerError)
app.route("/auth", auth)

// Your own endpoints use the same two checks.
app.use("/api/*", sameSiteOnly)
app.get("/api/hello", async (c) => {
  const { user } = await needUser(c)
  return c.json({ hello: user.email })
})

const server = Bun.serve({
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 3000),
  idleTimeout: 30, // Coming back from a provider may take 25 seconds.
  fetch: (req, server) => app.fetch(req, { address: server.requestIP(req)?.address }),
})
process.once("SIGTERM", async () => {
  await server.stop()
  await finish()
  process.exit()
})
```

`Bun.serve` replaces an `export default { fetch }` you may have. Keep the `address` line: it is how the limits tell people apart. Mails go out after the answer: `finish` waits for the last ones when a new version replaces the old.

**An app that isn't Hono** keeps its own server and puts the code above in a small Hono app beside it. Hand it every request whose path starts with `/auth/`, and the endpoints that need a signed-in user: `needUser` and `sameSiteOnly` only work inside Hono. `app.fetch(request, { address })` takes a standard `Request` and returns a `Response`.

## Your own tables

Point them at `auth_user.id`, a text column, and use the same connection:

```ts title="src/notes.ts"
import { db as authDb } from "./auth/db"

const db = authDb.withTables<{ note: { id: string; user_id: string; text: string } }>()

// CREATE TABLE note (
//   id      TEXT PRIMARY KEY,
//   user_id TEXT NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
//   text    TEXT NOT NULL
// )
export const notesOf = (userId: string) =>
  db.selectFrom("note").selectAll().where("user_id", "=", userId).execute()
```

Take the user's id from `needUser`, never from the request. An app with its own connection can keep it, to the same database. On SQLite, run `PRAGMA foreign_keys = ON` and `PRAGMA busy_timeout = 5000` on that one too: without the first, deleting an account leaves its rows behind.

`user` is the row of `auth_user`. Pick what you send to the browser from it. Its email is proven when `email_confirmed_at` is not `null`.

`sameSiteOnly` doesn't look at the body. Check what your own endpoints get.

## What it gives you

| From `./auth` | |
|---|---|
| `auth` | Every route under `/auth` |
| `needUser(c)` | `{ user, session }`, or answers `401 signed_out` |
| `needFreshUser(c)` | The same, only if they signed in within the last 10 minutes |
| `currentUser(c)` | The same, or `null` |
| `needMember(c, id, "admin")` | `{ user, session, organization, role }`, or answers `404 not_found` to whoever isn't in it and `403 not_allowed` below that role. Leave the role out for any member |
| `sameSiteOnly` | Refuses changes that another site asks for |
| `db`, from `./auth/db` | The connection, as a Kysely instance |
| `finish()` | Waits for the mails on their way, 10 seconds at most |
| `answerError` | Turns those refusals into answers. Without it on your app, they become 500s |

## Where things are

| File | |
|---|---|
| `routes-*.ts` | The endpoints |
| `sessions.ts` `links.ts` `codes.ts` `limits.ts` | Sessions and cookies, mailed links and codes, counting |
| `accounts.ts` | What signs a user in: their password and providers |
| `organizations.ts` | Members, roles, invitations |
| `providers.ts` | Following `providers.json` |
| `words.ts` `password.ts` | What a good email and password are, and hashing |
| `http.ts` `settings.ts` `db.ts` | Checks on every request, the environment, the tables |
| `emails/` | One function per mail. Change the words here |
