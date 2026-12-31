---
title: Signing in with a provider
description: Start, callback, who comes in, linking and unlinking.
---

Which providers there are, and what each one needs, is [data](/spec/provider-data). The steps are the same for all.

**Start.** `POST /auth/:provider/start`, `404 method_off` if it is not set up. It is a POST so that another site cannot start it.

- `return_to` is a path in your app, default `/`. It must start with one `/`, not be followed by `/` or `\`, hold only printable ASCII without `\`, and be at most 512 characters. Otherwise `400 invalid_request`.
- `link: true` links to the signed-in account, and needs a fresh session.
- Store an `auth_flow` row, good for 10 minutes, and set the cookie `__Host-auth_flow` (`auth_flow` on `http:`) with its own random value: `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`.
- Answer `{"url": …}`: the provider's address with `response_type=code`, the client id, `redirect_uri` = `AUTH_URL/auth/:provider/callback`, `state`, and what [its entry](/spec/provider-data) adds.

For tests, `AUTH_TEST_PROVIDERS` is one server that plays them all: `https://a.example/b` becomes `<it>/a.example/b`, for every address the server calls or sends people to.

**Callback.** Every outcome is a `302` that also clears the flow cookie, and the flow row is used up by the first request that names it from the right browser. In order:

1. Find the live flow by `state`, for this provider, whose `browser_hash` matches the flow cookie. Otherwise `sign_in_expired`. A request from another browser must not use the flow up.
2. `error` in the query: `sign_in_cancelled` for `access_denied`, else `sign_in_failed`. No `code`: `sign_in_failed`.
3. Trade the code at the token endpoint, from your server, with the same `redirect_uri` and the `code_verifier`. Then make the `requests`. For each: give up after 10 seconds, never follow redirects, read at most 1 MiB, send a `User-Agent`. Anything but a 200 with JSON, or a missing token: `sign_in_failed`. Some report a bad code with status 200 and an `error` field.
4. Learn who it is. When the entry has an `issuer`, the ID token must hold: `iss` as the entry says, `aud` equal to the client id (when it is a list: exactly that one), `exp` in the future and `iat` not more than 5 minutes ahead (60 seconds of slack on `exp`), `nonce` equal to the flow's when one was sent, and `sub` a non-empty string. When the `user` answer has a `sub` too, it must be the same one. The permanent id is a text of 1 to 255 characters or a whole number; without it, `sign_in_failed`.
5. Decide, below. Then `302` to `return_to`.

Provider tokens are never stored or logged. ◦ A name is cleaned and cut to fit. A picture is kept only when it is an `https:` address of at most 2048 characters.

*Why the ID token's signature is not checked: it comes straight from the provider over TLS, which OpenID Connect Core 3.1.3.7 accepts instead. Never take an ID token from anywhere else without checking it.*

**A provider that posts a form** (`form_post`, only Apple so far) comes back as a `POST` from another site, which brings no cookies. `POST /auth/:provider/callback` is the one path without the cross-site check, only for such a provider. It does nothing but answer `303` to the same address with `state`, `code`, `error` and the `callback` fields. Never the email in that form: it is unsigned.

## Who comes in

An email is **proven** when `verified` holds, and **vouched for** when `vouched` holds too. An address in a form this app would not accept is no email at all. `identity` = provider + permanent id.

| Signing in | |
|---|---|
| The identity is known | Sign in its user. The email is not looked at. While confirmation is on and that user is [unconfirmed](/spec/unconfirmed): `confirm_email`. |
| Unknown, the email is vouched for, and its account may be linked: `email_confirmed_at` is set and `auto_link` is 1 | Link it to that account, sign in, send the notice. If the account has another identity of this provider: `account_exists`. |
| Unknown, and the email, proven or not, has an account otherwise | `account_exists`. Nothing changes. |
| Unknown, and the email is proven and new | Create the user with it, confirmed, and the identity. Sign in. |
| Unknown, and no proven email | Create the user with `email` `NULL`, and the identity. Sign in. The address it claimed is not stored, not even in a log. |

`AUTH_LINK_BY_EMAIL=off` skips the second row.

**`auto_link`** is 1 while the address was proven by its inbox or by a provider that vouched for it. It is 0 on an account made from a weaker word or never confirmed, and becomes 0 when anything is unlinked: what the owner took out must not come back by itself. A changed email sets it to 1.

*Why two levels: a provider that checked an address once can say so forever. Google calls itself sure only of Gmail and Workspace addresses, and where a company sets its people's addresses, its administrator could name yours. That is enough to start a new account, which the inbox can take back (below), but not to open yours.*

*Why both sides: an account whose address was never proven may have been made by someone waiting for you. Linking you to it would leave them inside.*

*What `account_exists` gives away: with a provider that lets anyone claim any address, one can find out whether it has an account here. Making an account without an email instead would leave the person with two and no idea why. The limit on starts slows it down.*

**The inbox wins.** When a password reset finishes on an account whose `auto_link` is 0, its identities are deleted in the same transaction: someone else may have made it from a weak word. The notice names them.

| Linking | |
|---|---|
| The browser's session is gone, or is another user's than the one who started | `sign_in_expired` |
| The identity is this user's already | Fine. |
| The identity is someone else's, or this user has another account at this provider | `already_linked` |
| Otherwise | Link it. No new session, and the emails need not match. Send the notice. |

**Errors** go to `AUTH_URL/sign-in?error=<code>`, or for linking to `return_to` with `error=<code>` added to its query. Only the fixed codes: `sign_in_cancelled` `sign_in_expired` `sign_in_failed` `account_exists` `already_linked` `confirm_email`. Nothing the provider or the address said is repeated.

**Unlink.** `404 not_found` if it is not linked. `409 last_way_in` when no other way would be left: a password, or another linked provider that is on now. In the same transaction, set `auto_link` to 0 and end the user's other sessions and tokens. Send the notice. *Why: whoever linked it may still be signed in, and would link it again.*
