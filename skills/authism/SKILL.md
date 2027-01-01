---
name: authism
description: Adds self-owned authentication to an app by copying Authism's code (sign-up and sign-in with email and password, password reset, sign-in with Google, and with GitHub, Apple or others when asked for, sessions, rate limits, and when wanted mailed sign-in codes, phone apps and organizations) instead of installing an auth library, then checks it with a shared test suite. Use when someone asks for auth, login, sign-up, sessions, OAuth or organizations in their app, wants to replace an auth library or service, mentions Authism, or wants to port Authism to another language.
---

# Authism

A spec for auth in any language, with ready-made examples to copy into an app and a test that checks the result. It comes with its rules (`references/`), and its code, tables and tests (`assets/`). Links here lead to files in this folder. Nothing needs downloading except the packages the code uses.

- **The app is in JavaScript, TypeScript, Rust, Go or Blood:** add it.
- **Any other language:** port it.
- **It is there already and something is wrong:** run the tests, then read the reference for what failed.

It is only a backend. Pages are the app's own, in whatever it already uses.

## Add it

<!-- from the docs: add -->
1. **Pick the example** in the app's language, and read its page: [JavaScript and TypeScript](references/javascript.md), [Rust](references/rust.md), [Go](references/go.md) or [Blood](references/blood.md). If there is none, [port it](references/porting.md).
2. **Copy the auth folder**, whole: [`javascript/src/auth`](assets/javascript/src/auth) or [`rust/src/auth`](assets/rust/src/auth) to `src/auth`, [`go/auth`](assets/go/auth) to `auth`, or [`blood/src`](assets/blood/src) and [`blood/native`](assets/blood/native). Install what it uses; the language page lists it. Its `providers.json` still holds every provider: step 9 cuts it down.
3. **Use what the app already has:** its framework, its database library and its database. The libraries in our examples are only our picks. Don't add Hono or Kysely, say, to an app that uses something else: change just the lines that touch them, file by file, with the original beside you. Everything else stays as it is, such as the order of the checks, the transactions and the answers. The tests show whether it still follows the spec. Where the app has nothing yet, take our picks.
4. **Make the tables** from [`schema`](assets/schema): `1-sign-in.sql` for its database, in the app's own database and with its own migrations. Don't rename anything. An app that makes its tables when it starts makes these only if `auth_user` isn't there. The app's columns go in its own tables, pointing at `auth_user.id`.
5. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along: without it, everyone shares one limit.
6. **Set the environment.** `DATABASE_URL` and `AUTH_CONFIRM_EMAIL=off` are enough for a first run: no mail server, no keys. Tell the app's owner it is off, and [what that costs](references/unconfirmed.md). Put them in a `.env` that the app reads by itself, so it starts with the same command as before; what is already set wins over the file, even when it is empty. On any port but 3000, set `PORT` or `AUTH_URL` there too. Keep `.env` and the database file out of git, and add a `.env.example`.
7. **Guard the app's own endpoints** with the same session check, and those that change things with the same cross-site check. Ask for a fresh sign-in before anything dangerous.
8. **Bring the pages** in [Your frontend](references/frontend.md), with buttons only for the providers that `/auth/methods` names, made with whatever the app uses and in its look. [`demo/site/app.js`](assets/demo/site/app.js) shows every call.
9. **Keep only the chosen providers.** Cut the app's `providers.json` down to [the chosen ones](SKILL.md#which-providers), their entries unchanged. With none, the file is `{}`.
10. **Start it and sign up once**, the way a person would, at `localhost` and not `127.0.0.1`: changes from any address but `AUTH_URL` are refused. `/auth/methods` must name only chosen providers, and only those with keys.
11. **Test it, as the last step.** Build the app if it is built. In its folder, run `npx github:Blankeos/authism init` once, which writes down the recipe's version and the providers, then `npx github:Blankeos/authism test`. [How to read the result](references/testing.md#read-the-result). Fix what fails, build again, and run it again, until nothing does. Keep `authism.json` in git. In Rust, Go or Blood both need `--start "<command>"`, unless `authism.json` has it. When `init` can't start the app because its tables aren't there, [write the file by hand](references/testing.md#if-your-app-is-different).
<!-- end -->

### Turn on email confirmation

<!-- from the docs: confirm -->
Your app starts with `AUTH_CONFIRM_EMAIL=off`: people type an email and a password, and they are in. While it is off, anyone can register an address that isn't theirs, and without a mail server nobody can reset a password. [More on that](references/unconfirmed.md).

Turn it on before real people depend on their accounts:

1. Set `AUTH_URL` to where people open the app, and `SMTP_HOST` and `SMTP_FROM` to your mail server. [Settings](references/settings.md) has the rest.
2. Remove `AUTH_CONFIRM_EMAIL`.

Accounts made before then confirm their address the next time they sign in. To try it without a mail server, set `AUTH_CONFIRM_EMAIL=terminal`: on your own machine only, each mail is printed where the server runs.
<!-- end -->

### Which providers

<!-- from the docs: which -->
This is for the first setup, when the app gets its auth.

| They said | Build |
|---|---|
| Nothing about providers | Email and password, and Google. Also any provider the app signs people in with already, or whose OAuth client id and secret are in its settings |
| Some providers by name | Email and password, and exactly those |
| "Just email" | Email and password alone |

Don't ask which ones before you start. An API key, such as one for Google Maps, is not an OAuth key.

Add nothing for the others: no entry in `providers.json`, no button, no setting, no line in `.env` or `.env.example`.

One without keys stays off, and shows no button. [Turn one on](references/provider-list.md#turn-one-on) says how to leave it ready. If the app has its keys under other names, use the names from [the list](references/provider-list.md#the-list). Never print them.

When everything is done, end with one short offer that names a few they don't have, such as "Want any other providers, like GitHub or Apple? Just ask." Don't wait for the answer. Make this offer once, at the end of this first setup, and never in later work.
<!-- end -->

### Add a provider later

Change nothing else in the app.

<!-- from the docs: providers -->
1. **Paste its entry**, unchanged, from [`data/providers.json`](assets/javascript/src/auth/providers.json) into the `providers.json` in the app's auth folder. Leave the others there alone. Settings for a provider that isn't in there do nothing.
2. **Add its button** to the sign-in, sign-up and account pages. Pages that draw a button for each one that `/auth/methods` names have it already.
3. **Name its keys**, `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`, in `.env` and `.env.example`, empty until the person has them, and wherever the app's README lists them. A few providers need more: [the list](references/provider-list.md#the-list) says which. `AUTH_URL` is needed once they are filled in: until then its line can stay commented out.
4. **Say which callback to register** at the provider: `AUTH_URL/auth/sign-in/<id>/callback`, such as `https://app.example.com/auth/sign-in/google/callback`.
5. **Test it.** Add its id to `providers` in the app's `authism.json`, and run `npx github:Blankeos/authism test` in the app's folder. [More on that](references/testing.md). Then start the app: `/auth/methods` names the provider once its keys are set, and not before.
6. **Sign in with it once.** The entries were checked against the providers' docs, not with real keys.

```sh title=".env"
AUTH_URL=https://app.example.com
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
```

Someone whose account has the same email comes into that account, when the provider [proves the address](references/provider-list.md#the-list). Several don't: their people start without an email. `AUTH_LINK_BY_EMAIL=off` turns that off: then they sign in first and link it themselves.
<!-- end -->

### Codes, phone apps and organizations

<!-- from the docs: codes -->
All three are off, and most apps don't need them. When the person asks for one:

- **Signing in with a mailed code:** set `AUTH_CODE_KEY` to what `openssl rand -base64 32` prints. It needs mail. [How it works](references/codes.md).
- **Phone apps:** set `AUTH_APP_URLS` to the address of your app, such as `https://phone.example.com/signed-in`. [How it works](references/apps.md).
- **Organizations:** run `2-organizations.sql`, then set `AUTH_ORGANIZATIONS=on`. It only adds tables. [Who may do what](references/organizations.md).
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

The last step, after every change to the auth. In the app's folder, with Node or [Bun](https://bun.sh). It starts the app itself, with an empty database of its own.

```sh
node /path/to/this/skill/assets/suite/authism.js init   # once: writes authism.json
node /path/to/this/skill/assets/suite/authism.js test
```

This is the same as `npx github:Blankeos/authism test`, from the files that are here. Exit code `0` means that nothing failed, `1` that something did, `2` that it could not test. Then it says why.

- **Moved or renamed something?** Say so in `authism.json`. [The config](references/testing.md#the-config).
- **Something is "not checked"?** Pass that on. Never add a provider or a feature to make it go away.

## Never

- **Never loosen a test, or skip one, to get a pass.** When code and spec disagree, the spec is right.
- **Never rewrite the copied code from memory** or swap parts of it for an auth library. Change only what touches a library the app doesn't use.
- **Never link accounts just because the emails match.** The code links only when both sides are proven, by `verified` in `providers.json`. Never loosen it without a sentence in the provider's own docs.
- **Never log or print** a token, password, code, cookie or mail body, and never commit a real key.
- **Never add a provider that wasn't chosen**, not even as a comment or an empty setting.
- **Never leave email confirmation off quietly.** Tell the owner, and what it costs.
- **Never say it is "secure".** Say which tests passed, on which database, and what was not run.

## References

Load only what the step needs.

<!-- from the docs: references -->
- [The beliefs](references/beliefs.md): The thirteen rules every version holds to, and never breaks.
- [Blood](references/blood.md): Blood with its own web server and database drivers, for SQLite and PostgreSQL.
- [What changed](references/changes.md): Every version of the recipe, newest first, and what to do when your app was made from an older one.
- [Your frontend](references/frontend.md): The pages you bring, what they send, and what to do with each answer.
- [Go](references/go.md): The standard library with pgx or a pure Go SQLite, for PostgreSQL and SQLite.
- [JavaScript](references/javascript.md): TypeScript on Bun, with Hono and Kysely, for PostgreSQL and SQLite.
- [What it does not cover](references/not-covered.md): What is left out, and what no test here can see.
- [Port it to a new language](references/porting.md): How to write Authism in another language from the spec and the tests.
- [Providers](references/provider-list.md): Google, GitHub and 32 others to pick from, and how to add one. Which ones prove an email, and how each was checked.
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
- [Test your app](references/testing.md): One command attacks your app's sign-in and says what happened. How to run it, and how to tell it what is different in your app.
- [JWT add-on](references/tokens.md): Trade a session for a five-minute token that another service can check.
<!-- end -->
