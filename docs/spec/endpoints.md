---
title: Endpoints
description: Every path under /auth, and what each one does, step by step.
---

| | | Who | What |
|---|---|---|---|
| GET | `/auth/methods` | anyone | `{"email": true, "google": true, "github": false}`: what is on. `email` means mail works. |
| GET | `/auth/session` | anyone | `{"user": …, "session": …}`, or `{"user": null, "session": null}` when signed out. |
| POST | `/auth/sign-up` | anyone | `{"email"}` → sends a link. |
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

## Sign up

`POST /auth/sign-up` checks the email's form and the [limits](/spec/limits), **answers `200 {"ok": true}`, and only then** looks the address up and sends mail. *Why: an answer that comes before the lookup cannot tell the two cases apart, by content or by time.*

- Unknown address: a `sign_up` token, good for 24 hours, and the sign-up mail.
- Known address: the "you already have an account" mail, with no token.

`POST /auth/sign-up/finish`, in this order: `invalid_token` if the token is not live, `weak_password` or `invalid_request` (the link still works after), then in one transaction, in this order, create the user, use the token up, delete every other `sign_up` token for that address, and create a session. Answers `{"user": …, "session": …}`. If the address got an account meanwhile: `409 email_taken`.

*Why the password comes after the link: when it comes first, anybody can register your address with their password, and you activate it for them by clicking.*

## Sign in

Count the attempt ([limits](/spec/limits)), then look up the user, then verify. When the user does not exist or has no password, verify against a fixed dummy hash made with the same settings, so it takes as long. All three failures are the same `401 invalid_credentials`. An email or password in a bad form is that same failure too, except a wrong type or a missing field. Success answers `{"user": …, "session": …}`.

## Reset

`POST /auth/reset-password` works like sign-up: answer first. Only a known address gets mail, with a `reset_password` token good for 1 hour. An account without a password gets one too: this is how it adds one.

`finish`: check the token, then the password (the link still works after `weak_password`), then in one transaction, in this order, set the password if the token's address is still the account's (otherwise `invalid_token`), use the token up, delete **all** of the user's sessions and **all** of their tokens. Send the notice. It does **not** sign in. Answers `{"ok": true}`, and clears the session cookie.

## Change the password or email

`POST /auth/password`: in one transaction set the hash, delete every session including this one, delete the user's tokens, and make a new session for this browser. Answers `{"user": …, "session": …}`. Send the notice.

`POST /auth/email`: answers `{"ok": true}` first, like sign-up. A free address gets a `change_email` token (1 hour, with `user_id`). A taken one gets the "you already have an account" mail.

`POST /auth/email/finish`: the token must belong to the signed-in user, otherwise `400 invalid_token`, and it stays usable for its owner. *Why signed in: when the new address was mistyped, a stranger holds the link, and could take the account with it.* In one transaction, in this order, update the user's row, use the token up, change the email, delete every session and token of the user, and make a new session. `409 email_taken` if the address got an account meanwhile. The notice goes to the **old** address. Answers `{"user": …, "session": …}`.

## Sessions

`DELETE /auth/sessions/:id` with an id that is not one of yours: `404 not_found`, the same as one that never existed. Ending the current one clears the cookie.

## Delete the account

Deletes the user row; everything else goes with it. Clear the cookie, send the notice. Your own tables decide for themselves (`ON DELETE CASCADE`, or not).
