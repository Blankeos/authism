---
title: JavaScript
description: TypeScript on Bun, with Hono and Kysely, for PostgreSQL and SQLite.
---

**You can build this with the web framework and the ORM or query builder you like, or none at all. We just chose Hono, Bun, Kysely and PostgreSQL.** The spec is what matters. [Use your own](/javascript#with-your-own-framework-or-orm).

TypeScript on [Bun](https://bun.sh), with Hono for the routes and Kysely for the database. Works with PostgreSQL and SQLite. No build step, and no frontend framework.

## Install

Copy [`javascript/src/auth`](https://github.com/Blankeos/authism/tree/main/javascript/src/auth) to `src/auth`, then:

```sh
bun add hono kysely kysely-postgres-js postgres nodemailer @node-rs/argon2
bun add -d @types/bun @types/nodemailer
```

TypeScript needs `"module": "esnext"` and `"moduleResolution": "bundler"`. If it lists its `lib`, `dom` needs `dom.iterable` and `dom.asynciterable` beside it.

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

## With your own framework or ORM

Leave out `hono`, `kysely` and `kysely-postgres-js`, and put what the app uses in their place. Copy the folder, then change only these, file by file, with the original beside you:

| What | Where |
|---|---|
| Hono | `index.ts` `http.ts` `sessions.ts` and `routes-*.ts` |
| Kysely | `db.ts`, and the queries in `accounts.ts` `apps.ts` `codes.ts` `index.ts` `limits.ts` `links.ts` `mail.ts` `organizations.ts` `sessions.ts` and `routes-*.ts` |

The rest has neither. Keep everything that isn't a call to a library: the order of the checks, what is inside each transaction, the conditions of each query, the status codes and the headers. Then [run the tests](/testing): they don't care what is underneath.

Where others went wrong first:

- An address with a broken `%` in it, such as `/auth/sessions/%ff`, answers 404, not 500. Some frameworks fail on it before your code runs.
- Some servers give a `DELETE` without a body an empty one. Don't ask for JSON then.
- `better-sqlite3` runs a transaction without `await`: hash passwords before it starts.
- An error from the database may hold the values of the query. Don't log those.

## On Node

The code is written for Bun, and three things differ on Node. The snippets keep Hono and Kysely; in an app with others, only the ideas carry over. The shared tests pass there too, on SQLite, with these changes.

1. **SQLite.** `bun add` becomes `npm install`, and at the end of `src/auth/db.ts` your own driver replaces Bun's. PostgreSQL needs no change.

   ```ts title="src/auth/db.ts"
   const { default: Database } = await import("better-sqlite3")
   const file = new Database(url.slice("file:".length))
   file.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL")
   // As with Bun: a transaction that reads first and then writes would otherwise be refused at a busy moment.
   const prepare = (sql: string) => file.prepare(sql === "begin" ? "begin immediate" : sql)
   return new SqliteDialect({ database: { prepare, close: () => file.close() } })
   ```

   `setup.ts` reads its file with `readFile` from `node:fs/promises`. When it runs as `prestart`, and only makes what isn't there, `npm start` stays the only command.
2. **TypeScript.** Unless the app has a bundler, start it with [tsx](https://tsx.is): `node --env-file-if-exists=.env --import tsx src/server.js`.
3. **The server.** `@hono/node-server` stands in for `Bun.serve`. Beside a server of another kind, before any body parser:

   ```js title="src/server.js"
   import { getRequestListener } from "@hono/node-server"

   // `api` is the Hono app from above.
   const toAuth = getRequestListener((request, { incoming }) => {
     // Node gives a DELETE without a body an empty one, and the auth would ask for JSON.
     const empty = !incoming.headers["transfer-encoding"] && !Number(incoming.headers["content-length"] ?? 0)
     if (empty && request.method !== "GET" && request.method !== "HEAD")
       request = new Request(request.url, { method: request.method, headers: request.headers })
     return api.fetch(request, { address: incoming.socket.remoteAddress })
   })
   // `/auth` itself is one of them: it says who is signed in.
   app.use((req, res, next) => (/^\/auth(\/|$)/.test(req.path) ? toAuth(req, res) : next()))
   ```

### Next.js

`/auth` lives in route handlers, `app/auth/[[...path]]/route.ts` (two brackets, because `/auth` itself is one), as in [your own framework](/javascript#with-your-own-framework-or-orm). But they can't see the connection's address, and without it everyone shares one limit. So a small server starts Next and tells them. It also means the app can't run on serverless hosting such as Vercel:

```js title="server.mjs"
import { createServer } from "node:http"
import next from "next"

const port = Number(process.env.PORT || 3000)
const server = createServer()
const web = next({ dev: process.env.NODE_ENV !== "production", hostname: "localhost", port, httpServer: server })
const page = web.getRequestHandler()
await web.prepare()
server.on("request", (req, res) => {
  req.headers["x-authism-address"] = req.socket.remoteAddress ?? "" // always replaced: anyone can send this header
  void page(req, res)
})
server.listen(port, process.env.HOST || "127.0.0.1")
```

`npm run dev` and `npm start` run that file instead of `next`, `start` with `NODE_ENV=production`. Started any other way, that header is whatever the visitor claims, so don't. The [page headers](/frontend#headers) need a nonce for Next's own scripts: make it in `proxy.ts`. While developing, Next also needs `'unsafe-eval'` for scripts and `'unsafe-inline'` for styles. Run the tests on a build, because `next dev` runs only once per folder.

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
