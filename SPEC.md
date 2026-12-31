# The spec

Everything an implementation needs, in any language, with no need to read another implementation. **Must** is checked by the [suite](suite) wherever a request can show it; lines marked ◦ can't be seen from outside, so review them by hand. "Why" lines give the reason for a choice that isn't obvious.

Contents: [Settings](#settings) · [Tables](#tables) · [Secrets](#secrets) · [Emails and passwords](#emails-and-passwords) · [Unconfirmed emails](#unconfirmed-emails) · [Requests and answers](#requests-and-answers) · [Sessions](#sessions) · [Endpoints](#endpoints) · [Google and GitHub](#google-and-github) · [Mail](#mail) · [Limits](#limits) · [Races](#races) · [Token add-on](#token-add-on) · [Your frontend](#your-frontend) · [Later](#later)

## Settings

Environment variables. An empty value counts as not set.

| Name | Needed | What it is |
|---|---|---|
| `DATABASE_URL` | yes | `postgres://…` or `file:path/to/app.db` for SQLite. Support at least one. |
| `AUTH_CONFIRM_EMAIL` | no | `on` (default), `off`, or `terminal`. See [Unconfirmed emails](#unconfirmed-emails). |
| `AUTH_URL` | mostly | Where people open the app: `https://app.example.com`. An origin only: no path, no trailing slash. Without it: `http://localhost:PORT` (3000), but only while mail, Google and GitHub are all unset. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | together | Turns Google on. Callback to register: `AUTH_URL/auth/google/callback` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | together | Turns GitHub on (an OAuth App). Callback: `AUTH_URL/auth/github/callback` |
| `SMTP_HOST`, `SMTP_FROM` | together, unless `AUTH_CONFIRM_EMAIL` is `off` or `terminal` | Turns mail on. `SMTP_FROM` is `Name <address>` or an address. |
| `SMTP_PORT` | no | Default 587, or 465 with `SMTP_TLS=tls`. |
| `SMTP_TLS` | no | `starttls` (default, and the server must offer it), `tls`, or `none`. |
| `SMTP_USER`, `SMTP_PASSWORD` | together | If the mail server asks for them. |
| `AUTH_TRUSTED_PROXIES` | no | How many of your own proxies stand in front. Default 0. See [Limits](#limits). |
| `AUTH_TOKEN_KEY`, `AUTH_TOKEN_AUDIENCE` | together | Turns the [token add-on](#token-add-on) on. |
| `PORT`, `HOST` | no | Where a standalone server listens. The suite sets `PORT`. `HOST` is `127.0.0.1` unless you say otherwise. |
| `GOOGLE_ISSUER`, `GITHUB_URL`, `GITHUB_API_URL` | no | For tests: pretend providers. |

The server **must not start**, and must exit with an error that names the variable and never prints a secret value, when:

- a needed one is missing, or `DATABASE_URL` can't be read as an address (a `/`, `?`, `#` or `@` in its password must be percent-encoded);
- one is set without its partner;
- `AUTH_CONFIRM_EMAIL` is `on`, set or by default, and there is no `SMTP_HOST`. The error must name `AUTH_CONFIRM_EMAIL=off` as the way out: missing mail settings never turn confirmation off by themselves;
- `AUTH_CONFIRM_EMAIL` is anything but `on`, `off` or `terminal`, or is `terminal` with an `https:` `AUTH_URL` or with `SMTP_HOST` set;
- `AUTH_URL` is not an origin, or is `http:` for anything but `localhost`, `127.0.0.1` or `[::1]`;
- `SMTP_TLS=none` or a test provider address points anywhere but this machine;
- `AUTH_TRUSTED_PROXIES` is not a whole number from 0 up, or `AUTH_TOKEN_KEY` is not 32 bytes in base64.

**`terminal`** is `on` for your own machine: each mail is printed instead of sent.

**Without mail**, which only happens with `off`, reset and changing an email answer `404 method_off`; everything else works. With `off`, say so in one line when starting, and nowhere else.

## Tables

[`schema/postgres.sql`](schema/postgres.sql) and [`schema/sqlite.sql`](schema/sqlite.sql) are the exact tables: same names, columns and meaning in every language, so one dashboard can read them all. Your own columns go in your own tables, keyed by `auth_user.id`.

- Times are whole unix seconds. *Why: a timestamp without a time zone reads back hours off on a server outside UTC, and sessions end early or late.*
- Ids (`auth_user.id`, `auth_session.id`) are 128 random bits or more, in lower-case letters and digits. They are names, not secrets.
- Expired rows are deleted at the start and at least once an hour. ◦ Expiry is always checked when reading, never left to the cleanup.

## Secrets

Session tokens, email link tokens, `state`, the flow cookie, `nonce` and PKCE verifiers are each 32 bytes from the system's secure random source, in base64url without padding: 43 characters. ◦

Tokens, `state` and the flow cookie are stored as the lower-case hex SHA-256 of the 43 characters. *Why not Argon2: 256 random bits cannot be guessed, so a fast hash is enough and can be looked up.*

Looking a hash up in the database needs no constant-time comparison. Comparing two hashes in memory does. ◦

Never log a token, password, `code`, cookie or a mail's body. The suite reads your output to check.

## Emails and passwords

**An email** is trimmed, then ASCII letters are lowered. It must be printable ASCII without spaces, `"`, `<`, `>`, `,`, `;`, `:`, `\`, `(` or `)`, have exactly one `@`, something before it, and a domain that contains a dot and neither starts nor ends with one; at most 254 characters. Anything else is `400 invalid_email`. *Why ASCII only: Unicode case rules turn some look-alikes into ordinary letters, and a reset then goes to someone else.* Dots and `+tags` are kept: they are different addresses.

**A password** has 8 characters or more (Unicode code points) and at most 1024 bytes. Any character is fine, spaces included, and nothing is trimmed or cut. There are no rules about capitals or symbols, and it never expires. `400 weak_password` when it:

- is too short or too long,
- is on [the list](data/common-passwords.txt) (compared in lower case),
- is the account's email or the part before its `@`, or uses fewer than 5 different characters.

*Why 8: it is this project's choice, not the strictest advice. NIST SP 800-63B-4 asks for 15 when a password is the only step, as it is here. With 8, the list and the [limits](#limits) carry more of the weight, so keep both: nobody gets more than 100 guesses a day at one account, 36,500 in a year, and the list holds far more than that, the most used first. To follow NIST, raise the number: nothing else changes.*

**Stored** with Argon2id, version 19, a random salt of 16 bytes, at least 19 MiB of memory, 2 passes and 1 lane, in the usual form: `$argon2id$v=19$m=19456,t=2,p=1$salt$hash`. A hash made with other settings still verifies; after a correct sign-in, store a new one made with yours. *Until then such an account answers faster or slower than an unknown one, which tells that it exists: know this if you bring users from elsewhere.* Hash at most a few at a time (one per processor is a good start) and let the rest wait: each takes 19 MiB. ◦

The server hashes exactly the bytes it gets. Pages normalise to Unicode NFC before sending.

## Unconfirmed emails

By default nobody gets an account before their inbox, Google or GitHub has vouched for the address. `AUTH_CONFIRM_EMAIL=off` lets people in with an email and a password straight away, with no mail settings at all. It is fine for a first version, and allowed in production.

**What you lose while it is off:**

- Anyone can register an address that isn't theirs, and its real owner then finds it taken.
- Sign-up tells whether an address has an account: `409 email_taken`.
- Without mail settings there is no password reset, and no way to change an email. A stranger guessing on purpose can then also shut the password sign-in of an account for up to a day ([limits](#limits)), with no way around it unless Google or GitHub is linked.
- Someone holding your address can delete the account and register it again, which ends a link you were just sent. Ask for another one.

**What it never becomes.** `auth_user.email_confirmed_at` is `NULL` until the address is proven, and the user object says `"email_confirmed": false`. Such an address is only what someone typed:

- It never links or opens anything. Google or GitHub with the same address gets `account_exists`, in both modes. *Why not let the verified one in: it would share the account with whoever made it.*
- It gets no notices: they may reach a stranger.
- Your app must not trust it either: no invitations, no access by domain, nothing that says "this is them".

**What proves it:** finishing a sign-up or reset link, finishing an email change (for the new address), or a new account from Google or GitHub.

**When a reset proves an address for the first time**, the account may have been someone else's until then. Besides the password, every session and every token, also delete its linked identities, in the same transaction. What the account holds stays, and may be a stranger's: its `name`, and everything in your own tables. When `email_confirmed` becomes true, end whatever your app gave out that still opens something, such as API keys, invitations, webhooks and shares.

**Until then its `reset_password` tokens stay** when something else ends the user's tokens, such as a new password or an unlink. *Why: whoever took the address could otherwise kill each link before its real owner opens it.*

**Turning it on later** needs only the setting, and nothing in the database changes:

- Sessions that are open stay open until they end by themselves, 30 days at most. `POST /auth/password` would make a new one, so for an unconfirmed account it answers `403 confirm_email` and sends the confirm mail, like signing in.
- An unconfirmed account that signs in with the right password, or with a linked Google or GitHub, gets no session. Answer `403 confirm_email`, or go to `/sign-in?error=confirm_email`, and send the confirm mail: a `reset_password` link, so that whoever holds the inbox chooses the password. *Why not a link that only confirms: the real owner would click it, and the password of whoever registered their address would start to work.*
- That mail counts as a reset in the [limits](#limits). When they are full, send nothing and answer the same.
- `POST /auth/sign-up` for such an address sends the confirm mail too, not "you already have an account".

## Requests and answers

All paths start with `/auth`. Bodies and answers are JSON in UTF-8.

**A request that is not GET or HEAD must** pass these, in this order, before anything else happens:

1. `Origin`, if present, equals `AUTH_URL`, and `Sec-Fetch-Site`, if present, is `same-origin` or `none`. Otherwise `403 cross_site`. *Both headers absent is fine: that is a program, not a browser, and holds no one's cookies.*
2. The body, if there is one, is `application/json` (parameters such as `charset` allowed). Otherwise `415 not_json`. *Why: a form on another site cannot send that type.*
3. The body is at most 16 KiB. Otherwise `413 too_large`. Do not trust `Content-Length` alone.
4. It parses to an object whose named fields have the right type. Otherwise `400 invalid_request`. Unknown fields are ignored, and `null` in an optional one counts as left out. A string containing a NUL character is `400 invalid_request`.

GET never changes anything, except the provider callbacks. Never send CORS headers.

**Success** is `200` with the object shown, or `{"ok": true}` where none is shown. **Failure** is:

```json
{ "error": { "code": "invalid_credentials", "message": "That email and password don't match." } }
```

Codes are fixed; messages are for people and may be reworded or translated.

| Status | Codes |
|---|---|
| 400 | `invalid_request` `invalid_email` `weak_password` `invalid_token` |
| 401 | `signed_out` `invalid_credentials` |
| 403 | `cross_site` `sign_in_again` `confirm_email` |
| 404 | `not_found` `method_off` |
| 409 | `email_taken` `last_way_in` |
| 413, 415 | `too_large`, `not_json` |
| 429 | `too_many_requests`, with `Retry-After` in seconds |
| 500 | `internal`, and nothing about what went wrong |

Every answer under `/auth` has `Cache-Control: no-store`, except the public keys.

**The user** and **a session** always look like this:

```json
{ "id": "…", "email": "ana@example.com", "email_confirmed": true, "name": "Ana", "created_at": 1798700000,
  "has_password": true, "providers": ["github", "google"] }
```
```json
{ "id": "…", "created_at": 1798700000, "last_used_at": 1798700000, "expires_at": 1799304800,
  "ip": "203.0.113.7", "user_agent": "Mozilla/5.0 …", "current": true }
```

`name` may be `null`. `providers` is sorted. `ip` and `user_agent` may be `null`; in the user agent, bytes that are not UTF-8 are replaced, and it is cut at 400 characters (code points, not bytes).

**A name** is optional: 1 to 100 characters after trimming, no control characters, otherwise `400 invalid_request`. A provider's name is cleaned and cut to fit instead. It is what someone typed: escape it wherever you show it.

## Sessions

The cookie is `__Host-auth_session` with `Path=/; HttpOnly; Secure; SameSite=Lax`, no `Domain`, and `Max-Age` up to `expires_at`. When `AUTH_URL` is `http:` it is `auth_session` without `Secure`. *Why `__Host-`: a subdomain or a plain-http page cannot plant one.*

- **Signing in always makes a new session** with a new token, and deletes the session the browser's cookie named, if any. A token the server did not make is never accepted or adopted.
- **It ends** 7 days after it was last used, and 30 days after it was made whatever happens: `expires_at = min(now + 7 days, created_at + 30 days)`. *Why 30: NIST asks for a sign-in at least that often.*
- **Using it** (any `/auth` request that reads it, or your app's own check) updates `last_used_at` and `expires_at`, at most once an hour, and sends the cookie again when it does.
- **A session is fresh** for 10 minutes after it was made. Actions marked *fresh* below answer `403 sign_in_again` otherwise. The page then asks the person to sign in again, the way they always do, which makes a new session. *Why not "current password": people who only use Google have none, and one rule is easier to get right.*

A cookie that names no live session counts as signed out. Leave it alone: clearing it could remove the new one that another tab just got.

## Endpoints

| | | Who | What |
|---|---|---|---|
| GET | `/auth/methods` | anyone | `{"confirm_email": true, "mail": true, "google": true, "github": false}`. `mail`: reset and changing an email work. `confirm_email`: which kind of sign-up to show. |
| GET | `/auth/session` | anyone | `{"user": …, "session": …}`, or `{"user": null, "session": null}` when signed out. |
| POST | `/auth/sign-up` | anyone | `{"email"}` → sends a link. With confirmation off: `{"email", "password", "name"?}` → makes the account, signs in. |
| POST | `/auth/sign-up/finish` | anyone | `{"token", "password", "name"?}` → makes the account, signs in. |
| POST | `/auth/sign-in` | anyone | `{"email", "password"}` → signs in. |
| POST | `/auth/sign-out` | anyone | Ends this session and clears the cookie. Always succeeds. |
| POST | `/auth/reset-password` | anyone | `{"email"}` → sends a link. |
| POST | `/auth/reset-password/finish` | anyone | `{"token", "password"}` → sets the password. |
| POST | `/auth/link` | anyone | `{"token"}` → `{"purpose", "email"}` of a link that still works. Uses nothing up. |
| GET | `/auth/sessions` | signed in | `{"sessions": […]}`: live ones, newest first. |
| DELETE | `/auth/sessions/:id` | signed in | Ends one of your own. |
| DELETE | `/auth/sessions` | signed in | Signs out everywhere, here too. |
| POST | `/auth/password` | fresh | `{"password"}` → changes it, or sets the first one. |
| POST | `/auth/email` | fresh | `{"email"}` → sends a link to the new address. |
| POST | `/auth/email/finish` | signed in | `{"token"}` → changes the email. |
| DELETE | `/auth/user` | fresh | Deletes the account. |
| POST | `/auth/:provider/start` | anyone, or fresh to link | `{"return_to"?, "link"?}` → `{"url"}` to go to. |
| GET | `/auth/:provider/callback` | the browser that started | Comes back from Google or GitHub. |
| DELETE | `/auth/identities/:provider` | fresh | Unlinks Google or GitHub. |

`signed in` and `fresh` without a session are `401 signed_out`. Anything else under `/auth` is `404 not_found`.

### Sign up

`POST /auth/sign-up` checks the email's form and the [limits](#limits), **answers `200 {"ok": true}`, and only then** looks the address up and sends mail. *Why: an answer that comes before the lookup cannot tell the two cases apart, by content or by time.*

- Unknown address: a `sign_up` token, good for 24 hours, and the sign-up mail.
- Known address: the "you already have an account" mail, with no token.

`POST /auth/sign-up/finish`, in this order: `invalid_token` if the token is not live, `weak_password` or `invalid_request` (the link still works after), then in one transaction, in this order, create the user, use the token up, delete every other `sign_up` token for that address, and create a session. Answers `{"user": …, "session": …}`. If the address got an account meanwhile: `409 email_taken`.

**With confirmation off**, `POST /auth/sign-up` checks the email, the password and the name, counts the attempt, then creates the user with `email_confirmed_at` `NULL` and a session, in one transaction. Answers `{"user": …, "session": …}`, or `409 email_taken`. Links sent before the switch still work.

*Why the password comes after the link: when it comes first, anybody can register your address with their password, and you activate it for them by clicking.*

### Sign in

Count the attempt ([limits](#limits)), then look up the user, then verify. When the user does not exist or has no password, verify against a fixed dummy hash made with the same settings, so it takes as long. All three failures are the same `401 invalid_credentials`. An email or password in a bad form is that same failure too, except a wrong type or a missing field. Success answers `{"user": …, "session": …}`, except for an [unconfirmed account](#unconfirmed-emails) while confirmation is on.

### Reset

`POST /auth/reset-password` works like sign-up: answer first. Only a known address gets mail, with a `reset_password` token good for 1 hour. An account without a password gets one too: this is how it adds one.

`finish`: check the token, then the password (the link still works after `weak_password`), then in one transaction, in this order, set the password if the token's address is still the account's (otherwise `invalid_token`), use the token up, delete **all** of the user's sessions and **all** of their tokens. An address proven [for the first time](#unconfirmed-emails) also loses its linked identities here. Send the notice. It does **not** sign in. Answers `{"ok": true}`, and clears the session cookie.

### Change the password or email

`POST /auth/password`: in one transaction set the hash, delete every session including this one, delete the user's tokens ([one exception](#unconfirmed-emails)), and make a new session for this browser. Answers `{"user": …, "session": …}`. Send the notice.

`POST /auth/email`: answers `{"ok": true}` first, like sign-up. A free address gets a `change_email` token (1 hour, with `user_id`). A taken one gets the "you already have an account" mail.

`POST /auth/email/finish`: the token must belong to the signed-in user, otherwise `400 invalid_token`, and it stays usable for its owner. *Why signed in: when the new address was mistyped, a stranger holds the link, and could take the account with it.* In one transaction, in this order, update the user's row, use the token up, change the email, delete every session and token of the user, and make a new session. `409 email_taken` if the address got an account meanwhile. The notice goes to the **old** address. Answers `{"user": …, "session": …}`.

### Sessions

`DELETE /auth/sessions/:id` with an id that is not one of yours: `404 not_found`, the same as one that never existed. Ending the current one clears the cookie.

### Delete the account

Deletes the user row; everything else goes with it. Clear the cookie, send the notice. Your own tables decide for themselves (`ON DELETE CASCADE`, or not).

## Google and GitHub

**Start.** `POST /auth/:provider/start`, `404 method_off` if it is not set up. It is a POST so that another site cannot start it.

- `return_to` is a path in your app, default `/`. It must start with one `/`, not be followed by `/` or `\`, hold only printable ASCII without `\`, and be at most 512 characters. Otherwise `400 invalid_request`.
- `link: true` links to the signed-in account, and needs a fresh session.
- Store an `auth_flow` row, good for 10 minutes, and set the cookie `__Host-auth_flow` (`auth_flow` on `http:`) with its own random value: `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`.
- Answer `{"url": …}`:

| | Google | GitHub |
|---|---|---|
| Address | `https://accounts.google.com/o/oauth2/v2/auth` | `https://github.com/login/oauth/authorize` |
| Token endpoint | `https://oauth2.googleapis.com/token` | `https://github.com/login/oauth/access_token` |
| Both | `response_type=code`, `client_id`, `redirect_uri` = `AUTH_URL/auth/:provider/callback`, `state`, `code_challenge`, `code_challenge_method=S256`, `prompt=select_account` | the same |
| `scope` | `openid email profile` | `user:email` |
| Extra | `nonce` | |

For tests, `GOOGLE_ISSUER` moves the first two to `GOOGLE_ISSUER/authorize` and `GOOGLE_ISSUER/token` and becomes the expected `iss`; `GITHUB_URL` and `GITHUB_API_URL` replace `https://github.com` and `https://api.github.com`.

**Callback.** Every outcome is a `302` that also clears the flow cookie, and the flow row is used up by the first request that names it from the right browser. In order:

1. Find the live flow by `state`, for this provider, whose `browser_hash` matches the flow cookie. Otherwise `sign_in_expired`. A request from another browser must not use the flow up.
2. `error` in the query: `sign_in_cancelled` for `access_denied`, else `sign_in_failed`. No `code`: `sign_in_failed`.
3. Trade the code at the token endpoint, from your server, with `client_id`, `client_secret`, the same `redirect_uri` and `code_verifier`. Give up after 10 seconds, never follow redirects, and read at most 1 MiB. Any trouble: `sign_in_failed`. GitHub reports a bad code with status 200 and an `error` field.
4. Learn who it is.
   - **Google**, from the `id_token`: `iss` equals the issuer (for the real Google also `accounts.google.com` without `https://`), `aud` equals the client id (when it is a list: exactly that one), `exp` is in the future and `iat` not more than 5 minutes ahead (60 seconds of slack on `exp`), `nonce` equals the flow's, `sub` is a non-empty string. Otherwise `sign_in_failed`. The email counts only when `email_verified` is `true`.
   - **GitHub**: `GET https://api.github.com/user` for the numeric `id` and name, `GET https://api.github.com/user/emails` for the entry that is both `primary` and `verified`. Never the `email` in `/user`. GitHub wants a `User-Agent`.
5. Decide, below. Then `302` to `return_to`.

Provider tokens are never stored or logged. ◦

*Why the ID token's signature is not checked: it comes straight from Google over TLS, which OpenID Connect Core 3.1.3.7 accepts instead. Never take an ID token from anywhere else without checking it.*

**Who comes in** (`identity` = provider + permanent id):

| Signing in | |
|---|---|
| The identity is known | Sign in its user. The email is not looked at. While confirmation is on and that user is [unconfirmed](#unconfirmed-emails): `confirm_email`. |
| Unknown, and no verified email in an acceptable form | `email_not_verified` |
| Unknown, and the email has an account, confirmed or not | `account_exists`. Nothing changes. |
| Unknown, and the email is new | Create the user (with the provider's name) and the identity, sign in. |

| Linking | |
|---|---|
| The browser's session is gone, or is another user's than the one who started | `sign_in_expired` |
| The identity is this user's already | Fine. |
| The identity is someone else's, or this user has another account at this provider | `already_linked` |
| Otherwise | Link it. No new session, and the emails need not match. Send the notice. |

*Why a matching email never links by itself: providers verify an address once. The person may have lost it since, and a company or a new owner has it now. Google says so itself for addresses outside Gmail and Workspace.*

**Errors** go to `AUTH_URL/sign-in?error=<code>`, or for linking to `return_to` with `error=<code>` added to its query. Only the fixed codes: `sign_in_cancelled` `sign_in_expired` `sign_in_failed` `email_not_verified` `account_exists` `already_linked` `confirm_email`. Nothing the provider or the address said is repeated.

**Unlink.** `404 not_found` if it is not linked. `409 last_way_in` when no other way would be left: a password, or another linked provider that is on now. In the same transaction, end the user's other sessions and tokens. Send the notice. *Why: whoever linked it may still be signed in, and would link it again.*

## Mail

Sent after the answer, in the background; a failure is logged without the address's token or the body, and never shown. Every mail has a plain text part. Build links only from `AUTH_URL`.

| Mail | To | Holds |
|---|---|---|
| Sign up | the new address | `AUTH_URL/sign-up/finish#token=…` |
| Already have an account | the known address | `AUTH_URL/sign-in`. No token. |
| Reset | the account | `AUTH_URL/reset-password/finish#token=…` |
| Confirm | an unconfirmed account | The same link, in words that fit: confirm this address by choosing a password. |
| Change email | the new address | `AUTH_URL/change-email/finish#token=…` |
| Notice | the account, if its email is confirmed (the old address when the email changed) | What happened: password set or changed, email changed, Google or GitHub linked or unlinked, account deleted. No token. What to do if it wasn't them (below). |

**A notice says what really helps:** for a password or an unlink, reset the password. For a link: reset the password, sign in, then unlink it, because a reset leaves linked accounts in place. The notice after a reset names what is still linked, and says to unlink what they don't know: an earlier holder of the address may have signed up with their own Google. For a changed email or a deleted account, contact whoever runs the app: a reset from the old address does nothing any more.

*Why after `#`: browsers never send that part, so the token stays out of access logs and `Referer`.* Say in the mail how long the link works, and that it can be ignored if they didn't ask. Never put a name or anything else a stranger typed in a mail to someone else's address. *Why: your server would be sending their words.*

[emailfn](https://github.com/Blankeos/emailfn) previews the templates in every language here.

## Limits

Counted in `auth_limit`, in fixed windows, **before** the work, with one statement that adds and reads at once. Over the limit is `429` with `Retry-After`. Count in the order of the table and stop at the first that is full. *Why: one blocked guesser must not fill up the wider ones.* For sign-in, first look at `sign_in_address` without counting and stop if it is full: otherwise a blocked address still writes a row for every new email it tries. The answer is the same whether or not the account exists.

| Key | At most | For |
|---|---|---|
| `sign_in:<email>:<address>` | 5 in 15 minutes | `/auth/sign-in` |
| `sign_in_address:<address>` | 100 in 15 minutes | `/auth/sign-in` |
| `sign_in_email:<email>` | 100 in 24 hours | `/auth/sign-in` |
| `sign_up_address:<address>` | 20 in 1 hour | `/auth/sign-up` with confirmation off |
| `mail_address:<address>` | 20 in 1 hour | sign-up, reset and change email, together |
| `mail:<purpose>:<email>` | 5 in 1 hour | each of the three by itself: `sign_up`, `reset_password`, `change_email` |
| `start_address:<address>` | 60 in 15 minutes | `/auth/:provider/start` |

A correct password deletes the first key, for that email from that address. Only a finished reset deletes the third too. *Why not both after a correct password: the owner signing in would hand a guesser a new hundred each time. Why both limits: the first stops one guesser without locking the owner out; the third stops thousands of machines guessing at one account. When it is full, Google, GitHub and a password reset still work, and that is why mail counts each purpose by itself: a stranger who uses up someone's resets has only filled their inbox with working links.* An email in a bad form counts against the address only.

Finishing a link has no limit: nobody guesses 256 bits.

**The address** is the connection's own. With `AUTH_TRUSTED_PROXIES=n`, n > 0, it is the n-th value from the right of `X-Forwarded-For` (all such headers joined with commas), and the connection's own if there are fewer or it is not an IP address. `X-Forwarded-For` is ignored when n is 0. IPv6 counts by its first 64 bits; IPv4 written as IPv6 counts as IPv4. *Why from the right: everything further left was written by whoever sent the request.* Only your proxies may be able to reach the server's port; anyone else who can may claim any address.

## Races

- **Using a token or flow up** is one `DELETE … WHERE … AND expires_at > now RETURNING …`. No row back: it was used, or it expired.
- **Every transaction that makes or ends a user's sessions, or changes their password, email or identities, starts by updating that user's row.** That makes them wait for each other.
- **A change made by someone signed in** checks, after that update, that their session is still there. No: `401 signed_out`. Otherwise a stolen session could still change things just after a reset ended it.
- **Signing in with Google or GitHub** finds the identity, updates its user's row, and then looks whether the identity still belongs to that user. No: `sign_in_failed`. Otherwise someone whose link was just removed, by an unlink or a reset, could still come in behind it.
- **Sign-in** makes its session only if the user's `password_hash` is still the one it verified (`UPDATE auth_user SET updated_at = … WHERE id = … AND password_hash = …`, no row: read the user again, verify once more, and only then `invalid_credentials`). Without the second look, two correct sign-ins at once on an old hash refuse one of them. Without the check, a sign-in with the old password could slip in just after a reset.
- **Finishing a sign-up** creates the user before it touches a token. The unique email then makes two links for one address wait for each other; the other way round, each holds the row the other needs, and PostgreSQL ends one with a deadlock.
- **Unlink** counts what is left inside the transaction.
- Two people creating the same email or identity at once: the unique key decides, and the loser gets the ordinary answer (`email_taken`, `account_exists`), never a 500.
- Hash passwords before the transaction, not inside it. ◦

## Token add-on

For services that check a JWT themselves, such as PowerSync. Sessions stay in the database; this only trades one for a short-lived token. Off unless both settings are there, and then both paths are `404 not_found`.

- `AUTH_TOKEN_KEY` is an Ed25519 seed: `openssl rand -base64 32`. `AUTH_TOKEN_AUDIENCE` is who the tokens are for.
- `POST /auth/token`, signed in: `{"token": "…", "expires_at": …}`. Header `{"alg": "EdDSA", "typ": "JWT", "kid": …}`; claims `iss` = `AUTH_URL`, `aud`, `sub` = user id, `sid` = session id, `iat`, `exp` = 5 minutes later.
- `GET /auth/keys`: `{"keys": [{"kty": "OKP", "crv": "Ed25519", "x": …, "kid": …, "alg": "EdDSA", "use": "sig"}]}`, with `Cache-Control: public, max-age=300`. `kid` is the key's RFC 7638 thumbprint.

A token keeps working until it expires, even after signing out: at most 5 minutes. Never accept one as a session.

## Your frontend

Authism is a backend. Any frontend works, in any framework or none: it calls the endpoints above and brings these pages. [`example/index.html`](example/index.html) does all of it in one plain file.

| Path in your app | What it does |
|---|---|
| `/sign-in` | Asks for email and password, offers what `/auth/methods` says is on. Shows `?error=<code>` in your own words, and never prints the raw value. |
| `/sign-up`, `/reset-password` | Ask for the email, then say "check your inbox", whatever happens. When `/auth/methods` says `"confirm_email": false`, sign-up asks for a password too and the person is in. |
| `/sign-up/finish`, `/reset-password/finish` | Read `token` after the `#`, then remove it from the address bar. Ask `/auth/link` which address it is for and show it. Act only when the person presses the button. |
| `/change-email/finish` | The same, signed in. When signed out, send them to sign in and come back with the token. |

**Calling.** From the same origin as `AUTH_URL`, with `fetch` as it comes: the browser sends the cookie and the headers by itself. Send `Content-Type: application/json`. The session cookie is `HttpOnly`: ask `/auth/session` who is signed in, never look for the cookie.

**Deciding.** On `error.code`, never on `message`.

| When you get | Do |
|---|---|
| `signed_out` | Go to `/sign-in`. |
| `sign_in_again` | Ask them to sign in again, with their password or their provider, then repeat what they were doing. |
| `confirm_email` | Say a mail is on its way: they confirm the address by choosing a password. |
| `invalid_token` | Say the link is old or already used, and offer a new one. |
| `too_many_requests` | Say how long to wait, from `Retry-After`. |
| `account_exists` | Say that address already has an account: sign in the usual way, then link the provider in the account settings. |

**Google and GitHub.** POST to `/auth/:provider/start`, then `location.assign(url)`. The person comes back to `return_to`, or to `/sign-in?error=…`.

**Passwords.** Offer to show what is typed, let people paste, use `autocomplete="username"`, `"current-password"` and `"new-password"`, and send `password.normalize("NFC")`.

**Your own endpoints** find the user with the same session check, and those that change things need the same cross-site check as `/auth`.

## Later

Room left on purpose, nothing to build now:

- **Undoing a changed email** from the old address, for some days, would be one more `purpose` in `auth_token`. Until then, someone who takes a session within its first 10 minutes can move the account to their own address, and only you can move it back.
- **Passkeys** get a table of their own keyed by `user_id`, and count as a way in for `last_way_in`.
- **A second step** gets a table for its secret, and a `second_step` token between the password and the session. A half-finished sign-in is never a session.
- **Organisations** refer to `auth_user.id`. Which one is open belongs to the app, not to the session.
- **Signing in with an email code or link** would be one more `purpose` in `auth_token`. Left out because reset already covers a forgotten password, and NIST does not accept email as a way to prove who someone is.
