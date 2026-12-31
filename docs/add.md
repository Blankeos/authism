---
title: Add it to your app
description: The steps from an empty app to a working sign-in, checked by the tests.
---

Authism is code to copy, not a package to install. The code and its rules are yours afterwards.

## Steps

1. **Pick the version** in the app's language: [JavaScript](/javascript), [Rust](/rust), [Go](/go) or [Blood](/blood). If there is none, [port it](/porting).
2. **Copy the auth folder**, whole: [`javascript/src/auth`](https://github.com/Blankeos/authism/tree/main/javascript/src/auth) or [`rust/src/auth`](https://github.com/Blankeos/authism/tree/main/rust/src/auth) to `src/auth`, [`go/auth`](https://github.com/Blankeos/authism/tree/main/go/auth) to `auth`, or [`blood/src`](https://github.com/Blankeos/authism/tree/main/blood/src) and [`blood/native`](https://github.com/Blankeos/authism/tree/main/blood/native). Don't rewrite it. Install what it uses; the language page lists it.
3. **Make the tables** from [`schema`](https://github.com/Blankeos/authism/tree/main/schema): `1-sign-in.sql` for your database, with the app's own migrations. Don't rename anything. The app's columns go in its own tables, pointing at `auth_user.id`.
4. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along: without it, everyone shares one limit.
5. **Set the environment.** `DATABASE_URL` and `AUTH_CONFIRM_EMAIL=off` are enough for a first run: no mail server, no keys. Say so to the app's owner, with [what that costs](/spec/unconfirmed). The next section turns confirmation on.
6. **Guard the app's own endpoints** with the same session check, and those that change things with the same cross-site check. Ask for a fresh sign-in before anything dangerous.
7. **Bring the pages** in [Your frontend](/frontend), made with whatever the app uses. [`demo/site/app.js`](https://github.com/Blankeos/authism/blob/main/demo/site/app.js) shows every call.
8. **Run the tests** [against the app](/testing). Say what passed, what failed, and what was not run.

## Turn on email confirmation

While it is off, anyone can register an address that isn't theirs, and without a mail server nobody can reset a password. Turn it on before real people depend on their accounts:

1. Set `AUTH_URL` to where people open the app, and `SMTP_HOST` and `SMTP_FROM` to your mail server. [Settings](/spec/settings) has the rest.
2. Remove `AUTH_CONFIRM_EMAIL`.

Accounts made before then confirm their address the next time they sign in. To try it without a mail server, set `AUTH_CONFIRM_EMAIL=terminal`: on your own machine only, each mail is printed where the server runs.

## Codes, phone apps and organizations

All three are off until you switch them on:

- **Signing in with a mailed code:** set `AUTH_CODE_KEY` to what `openssl rand -base64 32` prints. It needs mail. [How it works](/spec/codes).
- **Phone apps:** set `AUTH_APP_URLS` to the address of your app, such as `https://phone.example.com/signed-in`. [How it works](/spec/apps).
- **Organizations:** run `2-organizations.sql`, then set `AUTH_ORGANIZATIONS=on`. It only adds tables. [Who may do what](/spec/organizations).

## Providers

[34 of them](/provider-list) need only settings, Google, GitHub and Apple among them.

1. Make an OAuth client at the provider, with the callback `AUTH_URL/auth/sign-in/<id>/callback`: `/auth/sign-in/google/callback`, `/auth/sign-in/github/callback`.
2. Set `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`. A few need more: the list says which.
3. Sign in with it once. The entries were checked against the providers' docs, not with real keys.

Your page shows a button for each one that `/auth/methods` names. Someone whose account has the same email comes into that account, when the provider [proves the address](/provider-list). Several don't: their people start without an email. `AUTH_LINK_BY_EMAIL=off` turns that off: then they sign in first and link it themselves.

## Behind a proxy

Set `AUTH_TRUSTED_PROXIES` to how many there are. Too low and everyone shares one limit; too high and anyone can pretend to be anyone.

## Rows from before

An app that already has data gets a `user_id` that may be empty. Empty means nobody's yet: show it to no one. Hand old rows to an account by its email only once that email is confirmed. Otherwise whoever registers the address first gets them.
