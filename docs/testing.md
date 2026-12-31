---
title: Test your app
description: Run the shared tests against your own app, and read the result.
---

Your agent runs these when it adds Authism. To run them again, say:

```text
Run the Authism tests against this app
```

A single command for it is on its way. Until then, this is what the agent does.

## How it works

One set of tests for every language. It starts your server with an empty database, plays the browser, every provider and the mail server, attacks it over HTTP, and looks into the database. It knows nothing about your code.

## Run it

From the [`suite`](https://github.com/Blankeos/authism/tree/main/suite) folder. It needs [Bun](https://bun.sh) and nothing to install. Without Bun, `npx -y bun run.ts` does the same.

```sh
AUTHISM_CMD="bun src/server.ts" AUTHISM_DIR=/path/to/your/app bun run.ts
```

Add part of a file name to run less: `bun run.ts reset`.

| Variable | |
|---|---|
| `AUTHISM_CMD` | Starts your server. Build it first: it has 20 seconds. It is stopped with `SIGTERM` once, so whatever starts it must pass that on. |
| `AUTHISM_DIR` | Where to run that. Default: here. |
| `AUTHISM_DATABASE` | `sqlite` (default), or a PostgreSQL address where databases may be made and dropped, such as `postgres://postgres:pretend@127.0.0.1:5432/postgres`. |
| `AUTHISM_AT_ONCE` | How many files run side by side. Default 4. |
| `AUTHISM_ORGANIZATIONS` | `on` when your server has [organizations](/spec/organizations). Otherwise those tests are skipped. |
| `AUTHISM_PROVIDERS` | The app's own `providers.json`, for the `chosen` file. [More](/testing#when-your-app-has-only-some-providers) |
| `AUTHISM_LIST` | Set it to see every test, not only failures. |

## When your app has only some providers

The tests sign in with every provider, so they need the whole [`providers.json`](https://github.com/Blankeos/authism/blob/main/data/providers.json). An app keeps only the ones it uses. So run them on a throwaway copy of the app with the whole file put back, and built again: the code is the same, only that list differs.

Run on the app as it is, the tests for missing providers fail, and so do those that use one along the way. With none, that is most of the tests; with Google and GitHub, about a third. It doesn't mean your app is broken, and it isn't a pass.

One file is for the app as it is. It checks that the app starts and works with just its own list, and offers nothing else:

```sh
AUTHISM_CMD="bun src/server.ts" AUTHISM_DIR=/path/to/your/app AUTHISM_PROVIDERS=/path/to/your/app/src/auth/providers.json bun run.ts chosen
```


## What your app must do

- **Read the [settings](/spec/settings) from the environment.** The tests set them all, `PORT` and `DATABASE_URL` too. When the app has a `.env`, they send the unused ones empty, so that it can't fill them in.
- **Not make the auth tables.** The tests do that, from [`schema`](https://github.com/Blankeos/authism/tree/main/schema). Your own tables are yours to make: use `IF NOT EXISTS`, and don't fail when only the auth tables are there.
- **Answer on `127.0.0.1`.**

Your own database is never touched. Each file gets a new one, dropped afterwards.

## Against a running server

For a debugger. `bun run.ts env` prints the settings to start it with; add your own `DATABASE_URL` (a throwaway one, with the tables made), `PORT` and `AUTH_URL`. Then:

```sh
AUTHISM_URL=http://localhost:3000 DATABASE_URL=file:test.db bun run.ts
```

Tests that need other settings are skipped, and output isn't searched for secrets.

## Read the result

A pass means these checks pass, no more: see [what it does not cover](/not-covered). When one fails, the [spec](/spec) is right and the code is wrong. Never loosen a test to get past it. A few measure time, and can fail on a busy machine: run that file again by itself before you believe it, or set `AUTHISM_AT_ONCE=1`.

## Do the tests notice?

`bun breaks.ts` in [`javascript`](https://github.com/Blankeos/authism/tree/main/javascript), [`rust`](https://github.com/Blankeos/authism/tree/main/rust) or [`blood`](https://github.com/Blankeos/authism/tree/main/blood) breaks the code between 130 and 340 ways, one at a time, and checks that a test fails each time. `go run ./breaks` in [`go`](https://github.com/Blankeos/authism/tree/main/go) does the same.
