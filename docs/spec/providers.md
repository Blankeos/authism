---
title: Google and GitHub
description: Start, callback, who comes in, linking and unlinking.
---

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
| The identity is known | Sign in its user. The email is not looked at. While confirmation is on and that user is [unconfirmed](/spec/unconfirmed): `confirm_email`. |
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
