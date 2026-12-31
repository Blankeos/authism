---
name: authism
description: Adds self-owned authentication to an app by copying Authism's code (sign-up with confirmed email, passwords, sign-in with Google, GitHub, Apple and 31 other providers, mailed sign-in codes, phone apps, password reset, sessions, organizations with roles and invitations, rate limits) instead of installing an auth library, then checks it with a shared test suite. Use when someone asks for auth, login, sign-up, sessions, OAuth or organizations in their app, wants to replace an auth library or service, mentions Authism, or wants to port Authism to another language.
---

# Authism

A small auth backend you copy into an app. It comes with its rules (`references/`), and its code, tables and tests (`assets/`). Links here lead to files in this folder. Nothing needs downloading except the packages the code uses.

- **The app is in JavaScript, TypeScript, Rust, Go or Blood:** add it.
- **Any other language:** port it.
- **It is there already and something is wrong:** run the tests, then read the reference for what failed.

It is only a backend. Pages are the app's own, in whatever it already uses.

## Add it

<!-- from the docs: add -->
1. **Pick the version** in the app's language: [JavaScript](references/javascript.md), [Rust](references/rust.md), [Go](references/go.md) or [Blood](references/blood.md). If there is none, [port it](references/porting.md).
2. **Copy the auth folder**, whole: [`javascript/src/auth`](assets/javascript/src/auth) or [`rust/src/auth`](assets/rust/src/auth) to `src/auth`, [`go/auth`](assets/go/auth) to `auth`, or [`blood/src`](assets/blood/src) and [`blood/native`](assets/blood/native). Don't rewrite it. Install what it uses; the language page lists it.
3. **Make the tables** from [`schema`](assets/schema): `1-sign-in.sql` for your database, with the app's own migrations. Don't rename anything. The app's columns go in its own tables, pointing at `auth_user.id`.
4. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along: without it, everyone shares one limit.
5. **Set the environment.** `DATABASE_URL` and `AUTH_CONFIRM_EMAIL=off` are enough for a first run: no mail server, no keys. Say so to the app's owner, with [what that costs](references/unconfirmed.md). The next section turns confirmation on.
6. **Guard the app's own endpoints** with the same session check, and those that change things with the same cross-site check. Ask for a fresh sign-in before anything dangerous.
7. **Bring the pages** in [Your frontend](references/frontend.md), made with whatever the app uses. [`demo/site/app.js`](assets/demo/site/app.js) shows every call.
8. **Run the tests** [against the app](references/testing.md). Say what passed, what failed, and what was not run.
<!-- end -->

### Turn on email confirmation

<!-- from the docs: confirm -->
While it is off, anyone can register an address that isn't theirs, and without a mail server nobody can reset a password. Turn it on before real people depend on their accounts:

1. Set `AUTH_URL` to where people open the app, and `SMTP_HOST` and `SMTP_FROM` to your mail server. [Settings](references/settings.md) has the rest.
2. Remove `AUTH_CONFIRM_EMAIL`.

Accounts made before then confirm their address the next time they sign in. To try it without a mail server, set `AUTH_CONFIRM_EMAIL=terminal`: on your own machine only, each mail is printed where the server runs.
<!-- end -->

### Codes, phone apps and organizations

<!-- from the docs: codes -->
All three are off until you switch them on:

- **Signing in with a mailed code:** set `AUTH_CODE_KEY` to what `openssl rand -base64 32` prints. It needs mail. [How it works](references/codes.md).
- **Phone apps:** set `AUTH_APP_URLS` to the address of your app, such as `https://phone.example.com/signed-in`. [How it works](references/apps.md).
- **Organizations:** run `2-organizations.sql`, then set `AUTH_ORGANIZATIONS=on`. It only adds tables. [Who may do what](references/organizations.md).
<!-- end -->

### Providers

<!-- from the docs: providers -->
[34 of them](references/provider-list.md) need only settings, Google, GitHub and Apple among them.

1. Make an OAuth client at the provider, with the callback `AUTH_URL/auth/sign-in/<id>/callback`: `/auth/sign-in/google/callback`, `/auth/sign-in/github/callback`.
2. Set `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`. A few need more: the list says which.
3. Sign in with it once. The entries were checked against the providers' docs, not with real keys.

Your page shows a button for each one that `/auth/methods` names. Someone whose account has the same email comes into that account, when the provider [proves the address](references/provider-list.md). Several don't: their people start without an email. `AUTH_LINK_BY_EMAIL=off` turns that off: then they sign in first and link it themselves.
<!-- end -->

### Behind a proxy

<!-- from the docs: proxy -->
Set `AUTH_TRUSTED_PROXIES` to how many there are. Too low and everyone shares one limit; too high and anyone can pretend to be anyone.
<!-- end -->

### Rows from before

<!-- from the docs: rows -->
An app that already has data gets a `user_id` that may be empty. Empty means nobody's yet: show it to no one. Hand old rows to an account by its email only once that email is confirmed. Otherwise whoever registers the address first gets them.
<!-- end -->

## Port it

Read the docs named here from `references/`, and copy the tables and the tests from `assets/`.

<!-- from the docs: port -->
1. **Read** [the beliefs](references/beliefs.md) and every page of [the spec](references/spec.md).
2. **Choose the parts.** No auth libraries. Fine to use: a web framework, a database driver, an Argon2 library, an SMTP client, the language's own crypto.
3. **Get the tests running early**, as soon as `/auth/methods` answers. Then go file by file: `requests`, `sign-up`, `sign-in`, `sessions`, `reset`, `account`, `providers`, `linking`, `limits`, `settings`, `token`, `unconfirmed`, `trouble`, `codes`, `apps`, and `organizations` once you have level 2.
4. **Run them on every database you support.** PostgreSQL finds races and deadlocks that SQLite can't.
5. **Check by hand** every line marked ◦.
6. **Add one line** to `LANGUAGES` in [`demo/start.ts`](https://github.com/Blankeos/authism/blob/main/demo/start.ts), and go through the demo with it.
7. **Break your code on purpose**, as [`breaks.ts`](assets/javascript/breaks.ts) does, and see that the tests notice.
<!-- end -->

## Run the tests

From `assets/suite`, with [Bun](https://bun.sh). They start the app themselves, with an empty database of their own.

```sh
AUTHISM_CMD="bun src/server.ts" AUTHISM_DIR=/path/to/the/app bun run.ts
```

If the server doesn't start, or a test fails for no clear reason, read [what the app must do](references/testing.md#what-your-app-must-do).

## Never

- **Never loosen a test, or skip one, to get a pass.** When code and spec disagree, the spec is right.
- **Never rewrite the copied code from memory** or swap parts of it for an auth library.
- **Never link accounts just because the emails match.** The code links only when both sides are proven, by `verified` in `providers.json`. Never loosen it without a sentence in the provider's own docs.
- **Never log or print** a token, password, code, cookie or mail body, and never commit a real key.
- **Never leave email confirmation off quietly.** Tell the owner, and what it costs.
- **Never say it is "secure".** Say which tests passed, on which database, and what was not run.

## References

Load only what the step needs.

<!-- from the docs: references -->
- [The beliefs](references/beliefs.md): The thirteen rules every version holds to, and never breaks.
- [Blood](references/blood.md): Blood with its own web server and database drivers, for SQLite and PostgreSQL.
- [Your frontend](references/frontend.md): The pages you bring, what they send, and what to do with each answer.
- [Go](references/go.md): The standard library with pgx or a pure Go SQLite, for PostgreSQL and SQLite.
- [JavaScript](references/javascript.md): TypeScript on Bun, with Hono and Kysely, for PostgreSQL and SQLite.
- [What it does not cover](references/not-covered.md): What is left out, and what no test here can see.
- [Port it to a new language](references/porting.md): How to write Authism in another language from the spec and the tests.
- [Providers](references/provider-list.md): 34 providers that need only settings, which ones prove an email and link by themselves, and how each was checked.
- [Rust](references/rust.md): Rust with axum and sqlx, for PostgreSQL and SQLite.
- [Phone apps](references/apps.md): How an app on a phone signs in through a provider, keeps its session, and links an account.
- [Signing in with a code](references/codes.md): Eight digits by mail, what guards them, and which account they open.
- [Endpoints](references/endpoints.md): Every path under /auth, and what each one does, step by step.
- [The spec](references/spec.md): How to read the spec, and which page holds what.
- [Limits](references/limits.md): What is counted, how much is allowed, and how to find the caller's address.
- [Mail](references/mail.md): Which mails go out, to whom, and what they may hold.
- [Organizations](references/organizations.md): Roles, invitations, and why there is always an owner. Level 2, off unless you switch it on.
- [Emails and passwords](references/passwords.md): What counts as an email, what makes a good password, and how it is hashed.
- [The provider file](references/provider-data.md): What each field of data/providers.json means, and how to add a provider.
- [Signing in with a provider](references/providers.md): Start, callback, who comes in, linking and unlinking.
- [Races](references/races.md): What to do when two requests come at the same moment.
- [Requests and answers](references/requests.md): Checks on every request, the shape of every answer, and the error codes.
- [Database Schema](references/schema.md): The tables of each level, ready to run on PostgreSQL and SQLite, and the rules they keep.
- [Secrets](references/secrets.md): How tokens and codes are made, and what the database keeps of them.
- [Sessions and cookies](references/sessions.md): Cookie names and attributes, how long a session lives, and what fresh means.
- [Settings](references/settings.md): Environment variables, and when the server must refuse to start.
- [Unconfirmed emails](references/unconfirmed.md): Letting people in before they prove their email, what that costs, and how to turn it back on.
- [Test your app](references/testing.md): Run the shared tests against your own app, and read the result.
- [JWT add-on](references/tokens.md): Trade a session for a five-minute token that another service can check.
<!-- end -->
