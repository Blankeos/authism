---
title: Add it by hand
description: The steps an agent follows, for doing them yourself.
---

[An agent can do this for you](/start). By hand it is the same: code to copy, not a package to install.

## Steps

1. **Pick the example** in the app's language, and read its page: [JavaScript and TypeScript](/javascript), [Rust](/rust), [Go](/go) or [Blood](/blood). If there is none, [port it](/porting).
2. **Copy the auth folder**, whole: [`javascript/src/auth`](https://github.com/Blankeos/authism/tree/main/javascript/src/auth) or [`rust/src/auth`](https://github.com/Blankeos/authism/tree/main/rust/src/auth) to `src/auth`, [`go/auth`](https://github.com/Blankeos/authism/tree/main/go/auth) to `auth`, or [`blood/src`](https://github.com/Blankeos/authism/tree/main/blood/src) and [`blood/native`](https://github.com/Blankeos/authism/tree/main/blood/native). Install what it uses; the language page lists it. Its `providers.json` still holds every provider: step 9 cuts it down.
3. **Use what the app already has:** its framework, its database library and its database. The libraries in our examples are only our picks. Don't add Hono or Kysely, say, to an app that uses something else: change just the lines that touch them, file by file, with the original beside you. Everything else stays as it is, such as the order of the checks, the transactions and the answers. The tests show whether it still follows the spec. Where the app has nothing yet, take our picks.
4. **Make the tables** from [`schema`](https://github.com/Blankeos/authism/tree/main/schema): `1-sign-in.sql` for its database, in the app's own database and with its own migrations. Don't rename anything. An app that makes its tables when it starts makes these only if `auth_user` isn't there. The app's columns go in its own tables, pointing at `auth_user.id`.
5. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along: without it, everyone shares one limit.
6. **Set the environment.** `DATABASE_URL` and `AUTH_CONFIRM_EMAIL=off` are enough for a first run: no mail server, no keys. Tell the app's owner it is off, and [what that costs](/spec/unconfirmed). Put them in a `.env` that the app reads by itself, so it starts with the same command as before; what is already set wins over the file, even when it is empty. On any port but 3000, set `PORT` or `AUTH_URL` there too. Keep `.env` and the database file out of git, and add a `.env.example`.
7. **Guard the app's own endpoints** with the same session check, and those that change things with the same cross-site check. Ask for a fresh sign-in before anything dangerous.
8. **Bring the pages** in [Your frontend](/frontend), with buttons only for the providers that `/auth/methods` names, made with whatever the app uses and in its look. [`demo/site/app.js`](https://github.com/Blankeos/authism/blob/main/demo/site/app.js) shows every call.
9. **Keep only the chosen providers.** Cut the app's `providers.json` down to [the chosen ones](/add#which-providers), their entries unchanged. With none, the file is `{}`.
10. **Start it and sign up once**, the way a person would, at `localhost` and not `127.0.0.1`: changes from any address but `AUTH_URL` are refused. `/auth/methods` must name only chosen providers, and only those with keys.
11. **Test it, as the last step.** Build the app if it is built. In its folder, run `npx github:Blankeos/authism init` once, which writes down the recipe's version and the providers, then `npx github:Blankeos/authism test`. [How to read the result](/testing#read-the-result). Fix what fails, build again, and run it again, until nothing does. Keep `authism.json` in git. In Rust, Go or Blood both need `--start "<command>"`, unless `authism.json` has it. When `init` can't start the app because its tables aren't there, [write the file by hand](/testing#if-your-app-is-different).

## Which providers

This is for the first setup, when the app gets its auth.

| They said | Build |
|---|---|
| Nothing about providers | Email and password, and Google. Also any provider the app signs people in with already, or whose OAuth client id and secret are in its settings |
| Some providers by name | Email and password, and exactly those |
| "Just email" | Email and password alone |

Don't ask which ones before you start. An API key, such as one for Google Maps, is not an OAuth key.

Add nothing for the others: no entry in `providers.json`, no button, no setting, no line in `.env` or `.env.example`.

One without keys stays off, and shows no button. [Turn one on](/provider-list#turn-one-on) says how to leave it ready. If the app has its keys under other names, use the names from [the list](/provider-list#the-list). Never print them.

When everything is done, end with one short offer that names a few they don't have, such as "Want any other providers, like GitHub or Apple? Just ask." Don't wait for the answer. Make this offer once, at the end of this first setup, and never in later work.

## Codes, phone apps and organizations

All three are off, and most apps don't need them. When the person asks for one:

- **Signing in with a mailed code:** set `AUTH_CODE_KEY` to what `openssl rand -base64 32` prints. It needs mail. [How it works](/spec/codes).
- **Phone apps:** set `AUTH_APP_URLS` to the address of your app, such as `https://phone.example.com/signed-in`. [How it works](/spec/apps).
- **Organizations:** run `2-organizations.sql`, then set `AUTH_ORGANIZATIONS=on`. It only adds tables. [Who may do what](/spec/organizations).

## Behind a proxy

Set `AUTH_TRUSTED_PROXIES` to how many there are. Too low and everyone shares one limit; too high and anyone can pretend to be anyone.

## Rows from before

An app that already has data gets a `user_id` that may be empty. Empty means nobody's yet: show it to no one. Hand old rows to an account by its email only once that email is confirmed. Otherwise whoever registers the address first gets them.
