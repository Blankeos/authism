---
title: Test your app
description: One command attacks your app's sign-in and says what happened. How to run it, and how to tell it what is different in your app.
---

In your app's folder:

```sh
npx github:Blankeos/authism test
```

It starts your app with an empty database, plays the browser, the mail server and the providers, and attacks the sign-in. No AI is involved: the same checks run every time. [A few measure time](/testing#in-a-script), and a very busy machine can fool those. It takes about a minute, and needs [Node](https://nodejs.org). With only [Bun](https://bun.sh), write `bunx --bun` in place of `npx`.

It starts the app with the `start` script in `package.json`, and says so. No such script, or an app in Rust, Go, Blood or another language with a `package.json` beside it? Then it doesn't guess. Build the app, and say how:

```sh
npx github:Blankeos/authism test --start "./server"
```

It uses SQLite. An app that only knows PostgreSQL also needs `--database`, with [a server where databases may be made](/testing#the-config).

After a fix, build again before you test again.

## If your app is different

Is Authism at `/auth`, as it comes? Then it runs without a config, but checks no providers, organizations or phone app. For those, or when something differs, put an `authism.json` in the app's folder, with only what the test must know:

```json title="authism.json"
{
  "path": "/api/auth",
  "routes": { "/sign-in": "/login", "/sign-up": "/register" },
  "providers": ["google", "github"]
}
```

A route takes everything under it along: here `/sign-in/google` is at `/api/auth/login/google`.

`npx github:Blankeos/authism init` looks at your app and writes a first one. It says what it found and what it didn't, so read it before you trust it. It takes `--start` and `--database` too, and writes down the first. If your app still has the whole list of providers, it writes down only those with keys. Like `test`, it starts the app with an empty database that has the auth tables, and [proves that the app uses it](/testing#what-it-does-to-your-app) before it sends anything that could change something. For an app that runs already it can't prove that, so it wants [`--throwaway`](/testing#an-app-that-already-runs).

## Read the result

```text
99 passed, 1 failed, 2 not checked. 21 seconds, tests of 0.1.0.
Providers checked: google.

FAILED

✗ a reset link works once
    A stranger could: use an old reset link again
    Look at: https://authism.pages.dev/spec/endpoints#reset
    In the code: the end of a reset: use the link up, and delete all sessions of the account
    Seen: The link worked a second time

NOT CHECKED
- phone apps: no "app_url" in authism.json
- https: everything ran over http, so nobody looked at whether the real site marks its cookie Secure
```

- **Failed:** what a stranger could do, and the page that says what is right. In an app made from Authism the [spec](/spec) is right and the code is wrong. Never loosen a test to get past it.
- **Not checked:** what it couldn't look at, and why. One reason is a limit of your app on all requests together, which can hide what a check wants to see. That is not a pass. It is no advice either: you don't need more providers, or phone apps, to be done.
- **Passed:** these checks pass, and no more than that. [What no test can see](/not-covered).

A last line tells you when a newer recipe is out, and [what changed](/changes). It is only a warning, and so is not being able to look, as when you are offline.

## What it does to your app

These tests make accounts, guess passwords and fill up limits. So:

- **It proves which database your app uses, before anything else.** The app gets a new, empty one, which is deleted afterwards. In an app made from Authism, the test puts a made-up session into it and asks the app who that is. Any other app signs up one person, whose address must then be in the new database. If it isn't, everything stops.
- **Only this machine.** Any other address is refused, unless you add a long option that says what it means. Only ever do that to an app that is yours, with data that may be lost.
- **The first link or code that the test asks for must reach the pretend mail server** before it asks for another. If it doesn't, everything stops. Providers are pretend ones too, as far as [your app lets them](/testing#a-sign-in-that-isnt-authism).
- **Settings that lead to something real are replaced.** That goes for databases, mail servers, and the keys of well-known mail services, in the `.env` files of the app's folder or in your shell. What `start` itself sets is left as it is.

**What can still happen.** When the test starts your app, and only then, this is the most:

- One account in a wrong database, if your app ignores all of the settings above. The test then says which address to look for, and where, if it can see that. An app made from Authism doesn't even get that one.
- Up to three mails to one address at `example.com`, which is nobody's, if the address of the mail service and its key are fixed in your code.
- More of those, if such an app also has no reset and no mailed code in its `routes`, and writes to everyone who signs up. Then nothing tells the test that mail goes out.
- Whatever your app does by itself when it starts, such as changing the tables of a database that is fixed in the code. It runs before anyone can look.

The test only looks at databases and mail. A payment service, a file store or a queue gets whatever your app sends to it when somebody signs up. Keep their keys out of `start` and `.env` while you test, or use test keys.

With `"throwaway": true`, or for an app that already runs, you say yourself that the database may be lost, and the test doesn't check which one it is.

## The config

Everything may be left out. A wrong name stops the test and tells you the nearest right one.

| | |
|---|---|
| `version` | The [recipe](/changes) your app was made from. `init` writes it, or `0.0.0` for an app from before there were numbers. If the tests are of another version, the result says so. |
| `start` | How to start the app. Default: the `start` script in `package.json`. |
| `database` | Where databases may be made and dropped, such as `postgres://postgres:pretend@127.0.0.1:5432/postgres`. Default: SQLite. |
| `path` | Where the auth is. Default: `/auth`. |
| `routes` | What is somewhere else, named as in [the endpoints](/spec/endpoints). Add the method if it differs: `"/reset-password/finish": "PUT /new-password"`. `false` when the app doesn't have it. |
| `fields` | [Fields](/testing#fields) with another name: `"email": "mail"`. For one route only: `"/sign-up": { "password": "secret" }`. A list sends the same value twice, for a "repeat your password". Anything that isn't text is sent as it is: `"terms": true`. |
| `providers` | The [ids](/provider-list#the-list) of the ones your app has. Only those are checked. Default: none. |
| `organizations` | `true` when the app has [them](/spec/organizations). |
| `app_url` | Your phone app's address, one of its [`AUTH_APP_URLS`](/spec/settings). |
| `authism` | `false` for a sign-in that isn't Authism. |
| `form` | `true` when the app takes forms instead of JSON. |
| `cookie` | The session cookie's name, if the test picks the wrong one. |
| `url`, `throwaway` | For [an app that already runs](/testing#an-app-that-already-runs). |

`--start` and `--database` on the command line win over the file.

### Fields

What each route is sent. Only a name that differs goes in the config.

| | |
|---|---|
| `/sign-up`, `/sign-in` | `email`, `password`. Add `"name": "name"` when signing up needs a name |
| `/reset-password` | `email` |
| `/reset-password/finish` | `token`, `password` (the new one) |
| `/password` | `current_password`, `password` (the new one) |
| `/sign-in/code` | `email` |
| `/sign-in/code/finish` | `code`. Add `"email": "email"` when it needs that too |
| `/sign-in/:provider` | `redirect_url`: where to go after signing in |

## What your app must do

- **Read `PORT` and `DATABASE_URL` from the environment**, and Authism's other [settings](/spec/settings). What is set there must win over the app's `.env`.
- **Answer on `127.0.0.1`.**
- **Leave the auth tables to the test**, when it starts the app. It makes them from [`schema`](https://github.com/Blankeos/authism/tree/main/schema). Your own tables are yours to make: use `IF NOT EXISTS`, and don't fail when only the auth tables are there.

Test it the way it runs in production: built, and with `NODE_ENV=production` in `start`. Many apps switch their limits off otherwise.

## A sign-in that isn't Authism

With `"authism": false`, about 25 checks run that make sense for any sign-in with an email and a password. They judge what a stranger gets out of it, not how the answers look. Authism's exact answers and tables, organizations and phone apps are not checked, and the result says so.

```json title="authism.json"
{
  "authism": false,
  "start": "NODE_ENV=production DB_FILE=$THROWAWAY/app.db SITE_URL=$AUTH_URL GOOGLE_ID=$GOOGLE_CLIENT_ID GOOGLE_SECRET=$GOOGLE_CLIENT_SECRET node server.js",
  "path": "/api",
  "routes": {
    "/": "/me",
    "/sign-in": "/login",
    "/reset-password": "/forgot",
    "/reset-password/finish": "/forgot/finish"
  },
  "fields": { "/reset-password/finish": { "password": "new_password" } },
  "providers": ["google"]
}
```

The app is started anew for each check, so `start` must also make its tables. It must be up within 90 seconds: build it before. These are set when it starts. Pass them on under the names your app reads:

| | |
|---|---|
| `PORT`, `AUTH_URL` | The port to listen on, and the app's own address |
| `$THROWAWAY` | An empty folder, for a database file |
| `DATABASE_URL` | An empty database, SQLite or the PostgreSQL one from `database` |
| `SMTP_HOST`, `SMTP_PORT` | The pretend mail server. It asks for no password, and has no TLS |
| `MAIL_SERVICE` | A pretend mail service, to use as the address of yours |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Made-up keys. The same for each provider in `providers` |

**Four routes are needed:** `/` (who is signed in, as JSON), `/sign-up`, `/sign-in` and `/sign-out`. Name the others that the app has: `/password`, `/reset-password` and its `/finish`, `/sign-in/code` and its `/finish`, `/sign-in/:provider` and its `/callback`. What you leave out is not checked.

**Another kind of database, or none?** The test can look into SQLite files and PostgreSQL. If the app keeps everything in memory, encrypts the addresses, or uses another database that may be lost, add `"throwaway": true`. Then nobody checks which one it is.

**Where to send someone after signing in:** if the app takes such an address, name its field, as in `"redirect_url": "next"`. Then the test tries to send people to another site with it. Otherwise that is "not checked".

**Mail and providers.** An app on Node or Bun needs nothing: its calls to well-known providers, and to mail services such as Resend, Postmark, SendGrid and Amazon SES, go to the pretend ones. In other languages the app must be able to take their addresses from its settings, such as `MAIL_URL=$MAIL_SERVICE` in `start`. Mail over SMTP works in any language. An app without mail needs nothing: leave those routes out.

## An app that already runs

Better let the test start it, since then it can check more. If it can't, for example because the app needs a debugger, start it with the test's settings and an empty database that may be lost. Here nobody makes the auth tables for you, so let the app make them first, the way it does for a new database. Put your own command in place of `npm start`:

```sh
eval "$(npx github:Blankeos/authism env)"
DATABASE_URL=file:throwaway.db PORT=3000 AUTH_URL=http://localhost:3000 npm start
```

Then, in the same folder in another terminal, with the same `DATABASE_URL` so that it can look into the tables:

```sh
DATABASE_URL=file:throwaway.db npx github:Blankeos/authism test http://localhost:3000 --throwaway
```

`--throwaway` says that this database may be filled with made-up accounts, or lost.

## In a script

It ends with `0` when nothing failed, `1` when something did, and `2` when it could not test. `--json` prints the result for programs, with the skipped checks in it.

A few checks measure time, or wait for something only so long. They try again when the machine is busy. If a failure speaks of time or of something that never came, run the command once more before you believe it. The other checks don't depend on that.

## Do the tests notice?

We break Authism on purpose, [hundreds of ways](https://github.com/Blankeos/authism/blob/main/javascript/breaks.ts), one at a time, and check that a test fails each time. The checks for other sign-ins are tried on [a small app](https://github.com/Blankeos/authism/tree/main/suite/sample) with 31 holes that we can switch on. [How the suite is made](https://github.com/Blankeos/authism/blob/main/suite/README.md).
