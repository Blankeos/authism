# Endpoints

Anyone may call these, unless one says *signed in* or *[fresh](../references/sessions.md)*.

| Endpoint | What it does |
|---|---|
| `GET /auth/methods` | `{"confirm_email": true, "mail": true, "providers": [{"id": "google", "name": "Google"}]}`. `providers`: the ones that are on, in the order of [the file](../references/provider-data.md). `mail`: reset and changing an email work. `confirm_email`: which kind of sign-up to show. |
| `GET /auth` | Who is signed in: `{"user": …, "session": …}`, or `{"user": null, "session": null}` when signed out. |
| `POST /auth/sign-up` | `{"email"}` → sends a link. With [confirmation off](../references/unconfirmed.md): `{"email", "password", "name"?}` → makes the account, signs in. |
| `POST /auth/sign-up/finish` | `{"token", "password", "name"?}` → makes the account, signs in. |
| `POST /auth/sign-in` | `{"email", "password"}` → signs in. |
| `GET /auth/sign-in/:provider` | A plain link, `?return_to=/path` if you like → `302` to the provider. |
| `GET /auth/sign-in/:provider/callback` | *The browser that started.* Comes back from the provider. |
| `POST /auth/sign-in/:provider/callback` | *Only a provider that [posts a form](../references/providers.md).* Leads to the line above. |
| `POST /auth/sign-out` | Ends this session and clears the cookie. Always succeeds. |
| `POST /auth/reset-password` | `{"email"}` → sends a link. |
| `POST /auth/reset-password/finish` | `{"token", "password"}` → sets the password. |
| `POST /auth/link` | `{"token"}` → `{"purpose", "email"}` of a link that still works. Uses nothing up. |
| `GET /auth/sessions` | *Signed in.* `{"sessions": […]}`: live ones, newest first. |
| `DELETE /auth/sessions/:id` | *Signed in.* Ends one of your own. |
| `DELETE /auth/sessions` | *Signed in.* Signs out everywhere, here too. |
| `POST /auth/password` | *Fresh.* `{"password"}` → changes it, or sets the first one. |
| `POST /auth/email` | *Fresh.* `{"email"}` → sends a link to the new address. |
| `POST /auth/email/finish` | *Signed in.* `{"token"}` → changes the email. |
| `DELETE /auth/user` | *Fresh.* Deletes the account. |
| `POST /auth/providers/:provider` | *Fresh.* `{"return_to"?}` → `{"url"}` to go to, which links the provider. |
| `DELETE /auth/providers/:provider` | *Fresh.* Unlinks it. |

Without a session, *signed in* and *fresh* answer `401 signed_out`. Anything else under `/auth` is `404 not_found`.

## Sign up

`POST /auth/sign-up` checks the email's form and the [limits](../references/limits.md), **answers `200 {"ok": true}`, and only then** looks the address up and sends mail. *Why: an answer that comes before the lookup cannot tell the two cases apart, by content or by time.*

- Unknown address: a `sign_up` token, good for 24 hours, and the sign-up mail.
- Known address: the "you already have an account" mail, with no token.

`POST /auth/sign-up/finish`, in this order: `invalid_token` if the token is not live, `weak_password` or `invalid_request` (the link still works after), then in one transaction, in this order, create the user, use the token up, delete every other `sign_up` token for that address, and create a session. Answers `{"user": …, "session": …}`. If the address got an account meanwhile: `409 email_taken`.

**With confirmation off**, `POST /auth/sign-up` checks the email, the password and the name, counts the attempt, then creates the user with `email_confirmed_at` `NULL` and a session, in one transaction. Answers `{"user": …, "session": …}`, or `409 email_taken`. Links sent before the switch still work.

*Why the password comes after the link: when it comes first, anybody can register your address with their password, and you activate it for them by clicking.*

## Sign in

Count the attempt ([limits](../references/limits.md)), then look up the user, then verify. When the user does not exist or has no password, verify against a fixed dummy hash made with the same settings, so it takes as long. All three failures are the same `401 invalid_credentials`. An email or password in a bad form is that same failure too, except a wrong type or a missing field. Success answers `{"user": …, "session": …}`, except for an [unconfirmed account](../references/unconfirmed.md) while confirmation is on.

## Reset

`POST /auth/reset-password` works like sign-up: answer first. Only a known address gets mail, with a `reset_password` token good for 1 hour. An account without a password gets one too: this is how it adds one.

`finish`: check the token, then the password (the link still works after `weak_password`), then in one transaction, in this order, set the password of the account that has the token's address, if it is [the right one](../references/unconfirmed.md#what-proves-it) (otherwise `invalid_token`), use the token up, delete **all** of the user's sessions and `change_email` tokens, and their reset links to this address, but not those to [an address they left](../references/unconfirmed.md#what-proves-it). If `from_mail` was 0, the account also [loses its identities](../references/providers.md#who-comes-in) here. Send the notice. It does **not** sign in, and leaves the cookie alone: it may be another account's. Answers `{"ok": true}`.

## Change the password or email

`POST /auth/password`: `409 no_email` when the account has none, since nobody could sign in with the password. `403 confirm_email`, and the confirm mail, while nobody has [shown the inbox](../references/providers.md#who-comes-in) of an address that a provider confirmed, or that [nobody did](../references/unconfirmed.md#turning-it-on-later) while confirmation is on. Without mail that is `404 method_off`. Otherwise in one transaction set the hash, delete every session including this one, delete the user's `change_email` tokens, and make a new session for this browser. Answers `{"user": …, "session": …}`. Send the notice.

`POST /auth/email`: `403 confirm_email` and the confirm mail while nobody has [shown the inbox](../references/providers.md#who-comes-in) of an address that a provider confirmed. Otherwise answers `{"ok": true}` first, like sign-up. A free address gets a `change_email` token (1 hour, with `user_id`). A taken one gets the mail that a sign-up would send there.

`POST /auth/email/finish`: the token must belong to the signed-in user, otherwise `400 invalid_token`, and it stays usable for its owner. *Why signed in: when the new address was mistyped, a stranger holds the link, and could take the account with it.* In one transaction, in this order, update the user's row, use the token up, change the email, set `from_mail` to 1, delete every session and `change_email` token of the user, and make a new session. `409 email_taken` if the address got an account meanwhile. The notice goes to the **old** address, if there was one. Answers `{"user": …, "session": …}`.

## Sessions

`DELETE /auth/sessions/:id` with an id that is not one of yours: `404 not_found`, the same as one that never existed. Ending the current one clears the cookie.

## Delete the account

Deletes the user row; everything else goes with it, except [links that were mailed](../references/unconfirmed.md#what-proves-it). Clear the cookie, send the notice. Your own tables decide for themselves (`ON DELETE CASCADE`, or not).
