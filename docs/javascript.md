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

With SQLite and nothing else to migrate:

```sh
sqlite3 app.db < sqlite.sql
```

Or copy [`setup.ts`](https://github.com/Blankeos/authism/blob/main/javascript/src/setup.ts), which does it for both databases.

## Mount it

```ts title="src/server.ts"
import { Hono } from "hono"
import { type Env, answerError, auth, needUser, sameSiteOnly } from "./auth"

const app = new Hono<Env>()
app.onError(answerError)
app.route("/auth", auth)

// Your own endpoints use the same two checks.
app.use("/api/*", sameSiteOnly)
app.get("/api/hello", async (c) => {
  const { user } = await needUser(c)
  return c.json({ hello: user.email })
})

Bun.serve({
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 3000),
  fetch: (req, server) => app.fetch(req, { address: server.requestIP(req)?.address }),
})
```

Keep the `address` line. It is how the limits tell people apart.

**An app that isn't Hono** can still hand over every request whose path starts with `/auth/`: `auth` is mounted in a small Hono app, and `app.fetch(request, { address })` takes a standard `Request` and returns a `Response`.

## What it gives you

| From `./auth` | |
|---|---|
| `auth` | Every route under `/auth` |
| `needUser(c)` | `{ user, session }`, or answers `401 signed_out` |
| `needFreshUser(c)` | The same, only if they signed in within the last 10 minutes |
| `currentUser(c)` | The same, or `null` |
| `sameSiteOnly` | Refuses changes that another site asks for |
| `answerError` | Turns those refusals into answers. Without it on your app, they become 500s |

## Where things are

| File | |
|---|---|
| `routes-*.ts` | The endpoints |
| `sessions.ts` `links.ts` `limits.ts` | Sessions and cookies, mailed links, counting |
| `providers.ts` | Talking to Google and GitHub |
| `words.ts` `password.ts` | What a good email and password are, and hashing |
| `http.ts` `settings.ts` `db.ts` | Checks on every request, the environment, the tables |
| `emails/` | One function per mail. Change the words here |
