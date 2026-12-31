---
title: Add it to your app
description: The steps from an empty app to a working sign-in, checked by the tests.
---

Authism is code to copy, not a package to install. The code and its rules are yours afterwards.

## Steps

1. **Pick the version** in the app's language: [JavaScript](/javascript). If there is none, [port it](/porting).
2. **Copy the auth folder**: [`javascript/src/auth`](https://github.com/Blankeos/authism/tree/main/javascript/src/auth), whole, to `src/auth`. Don't rewrite it. Install the packages it uses; the [language page](/javascript) lists them.
3. **Make the tables** from [`schema`](https://github.com/Blankeos/authism/tree/main/schema), with the app's own migrations. Don't rename anything. The app's columns go in its own tables, pointing at `auth_user.id`.
4. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along: without it, everyone shares one limit.
5. **Set the environment**: [Settings](/spec/settings) has every name. No mail server yet? The server refuses to start until someone chooses `AUTH_CONFIRM_EMAIL=off`. Tell them [what that costs](/spec/unconfirmed) and let them choose; never set it quietly. Behind a proxy, set `AUTH_TRUSTED_PROXIES` to how many there are. Too low and everyone shares one limit; too high and anyone can pretend to be anyone.
6. **Guard the app's own endpoints** with the same session check, and those that change things with the same cross-site check. Ask for a fresh sign-in before anything dangerous.
7. **Bring the pages** in [Your frontend](/frontend), made with whatever the app uses. [`demo/site/app.js`](https://github.com/Blankeos/authism/blob/main/demo/site/app.js) shows every call.
8. **Run the tests** [against the app](/testing). Say what passed, what failed, and what was not run.

## Google and GitHub

Make an OAuth client at each and register these callbacks:

- `AUTH_URL/auth/google/callback`
- `AUTH_URL/auth/github/callback`

Set the id and the secret, and it is on. Without them, `/auth/methods` says it is off and your page hides the button.

## Mail

Set `SMTP_HOST` and `SMTP_FROM`. On your own machine, `AUTH_CONFIRM_EMAIL=terminal` prints each mail instead. No mail server for a first version? [`AUTH_CONFIRM_EMAIL=off`](/spec/unconfirmed), and know what you lose.
