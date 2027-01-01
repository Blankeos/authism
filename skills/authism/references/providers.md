# Signing in with a provider

Which providers there are, and what each one needs, is [data](../references/provider-data.md). The steps are the same for all.

**Start.** `GET /auth/sign-in/:provider` is a plain link that answers `302` to the provider. In this order, with nothing stored or counted before the last two steps:

1. `404 not_found` unless a person is going there: not for `HEAD`, not when `Sec-Fetch-Dest` is there and isn't `document`, not when `Sec-Purpose` starts with `prefetch`. `404 method_off` if the provider is not set up. *Why: a link that is only read ahead would replace the cookie of a visit under way, and use up the limit.*
2. When `Sec-Fetch-Site` is there and isn't `same-origin` or `none`: `302` to `/sign-in`. *Why: otherwise another site's link could sign someone in, or over into another account, without them choosing to. Browsers from before 2023, and `http:` outside your own machine, don't send it. There this can happen, but only ever with the person's own account at the provider: the state and the cookie below still keep anyone else's out.*
3. `redirect_url`, in the query, is a path in your app, default `/`. It must start with one `/`, not be followed by `/` or `\`, hold only the characters `!` to `~` without `\` (so no spaces: an address writes them as `%20`), and be at most 512 characters. Or it is the address of [a phone app](../references/apps.md), which has rules of its own and skips step 2. Otherwise `400 invalid_request`. An app's address that isn't on the list doesn't skip it: from another site that ends at `/sign-in`, like everything else.
4. Count it ([limits](../references/limits.md)). Full: `302` to `/sign-in?error=too_many_requests`. Any trouble from here on ends at `/sign-in?error=sign_in_failed`: a person is looking at this page.
5. Store an `auth_flow` row, good for 10 minutes, and set the cookie `__Host-auth_flow` (`auth_flow` on `http:`) with its own random value: `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`. Go to the provider's address with `response_type=code`, the client id, `redirect_uri` = `AUTH_URL/auth/sign-in/:provider/callback`, `state`, and what [its entry](../references/provider-data.md) adds.

**Linking starts with a POST.** `POST /auth/providers/:provider` with `{"redirect_url"?}` links to the signed-in account and needs a fresh session. It passes [the checks of every POST](../references/requests.md), counts the same limit, does step 5 with the user's id in the row and [after taking the user's row](../references/races.md), and answers `{"url": …}` for the page to go to. Its errors are ordinary JSON. *Why not a link: it changes an account.* An app's request here is `400 invalid_request`: it [does it another way](../references/apps.md#linking-a-provider).

For tests, `AUTH_TEST_PROVIDERS` is one server that plays them all: `https://a.example/b` becomes `<it>/a.example/b`, for every address the server calls or sends people to.

**Callback.** Every outcome is a `302`, and the flow row is used up by the first request that names it from the right browser. Once that row is found, the answer also clears [its cookie](../references/apps.md#signing-in-with-a-provider). In order:

1. Find the live flow by `state`, for this provider, whose `browser_hash` matches the flow cookie. Otherwise `sign_in_expired`, and no cookie is cleared. A request from another browser must not use the flow up. *Why: nothing tells whose visit that was, and any site can send someone here. Another visit under way must not end with it. The cookies last ten minutes anyway.*
2. `error` in the query: `sign_in_cancelled` for `access_denied` and for what the entry lists in `cancelled`, else `sign_in_failed`. No `code`: `sign_in_failed`.
3. Trade the code at the token endpoint, from your server, with the same `redirect_uri` and the `code_verifier`. Then make the `requests`. For each: give up after 10 seconds, or when 25 have passed since the person came back (asking for the discovery document counts, as after a restart), never follow redirects, read at most 1 MiB, send a `User-Agent`. Anything but a 200 with JSON of the shape the entry expects (a list where it has `pick`), or a missing token: `sign_in_failed`. The answer to the code must hold an `access_token`, a text that isn't empty, for every provider, also when only the ID token is read. With an `issuer` it must hold an `id_token` too. *Why: read as an empty list, a broken answer would open a second account without the email.* Some report a bad code with status 200 and an `error` field.
4. Learn who it is. When the entry has an `issuer`, the ID token must hold: `iss` as the entry says, `aud` equal to the client id (when it is a list: exactly that one), `exp` in the future and `iat` there and not more than 5 minutes ahead (60 seconds of slack on `exp`; both are numbers, and may have a fraction), `nonce` equal to the flow's when one was sent, and `sub` a non-empty string. A setting with a `claim` must match it. When the `user` answer has a `sub` too, it must be the same one. The permanent id is a text of 1 to 255 characters or a whole number; without it, `sign_in_failed`. Never round one: when your language can't hold a number exactly (above 2^53 in JavaScript), refuse it. The same for a text that isn't valid Unicode, such as half an emoji or broken bytes, or that holds a NUL. *Why: two people would become one.* An id of several parts has `%` written as `%25` and `:` as `%3A` in each, then `:` between them.
5. Decide, below. Then `302` to `AUTH_URL` + `redirect_url`, exactly as it was written.

Anything else that goes wrong, on your side too, is logged and ends as `sign_in_failed`: a person is looking at this page. A provider that is not set up has no callback: `404 method_off`, and `not_found` for one nobody knows. `HEAD` is `404` as well, and uses nothing up. *Why: previews and scanners send it.*

Provider tokens are never stored or logged, not even inside a JSON parser's error. ◦ A name is cleaned and cut to fit, between characters and never inside one. A picture is kept only when it is an `https:` address of at most 2048 characters.

*Why the ID token's signature is not checked: it comes straight from the provider over TLS, which OpenID Connect Core 3.1.3.7 accepts instead. Never take an ID token from anywhere else without checking it.*

**A provider that posts a form** (`form_post`, only Apple so far) comes back as a `POST` from another site, which brings no cookies. `POST /auth/sign-in/:provider/callback` is the one path without the cross-site check, only for such a provider. It does nothing but answer `303` to the same address with `state`, `code`, `error` and the `callback` fields. It is read as a form whatever its `Content-Type` says. More than 16 KiB is `413 too_large`, as everywhere. Never the email in that form: it is unsigned.

## Who comes in

An email is **proven** when every check in `verified` holds, and that is asked only of [providers whose word is good enough](../references/provider-data.md#add-one) to open an account. Everything else is only claimed, also when the provider calls it verified. An address in a form this app would not accept is no email at all. An *identity* is a provider and the permanent id there: one row of `auth_account`.

| Signing in | |
|---|---|
| The identity is known | Sign in its user. The email is not looked at. While confirmation is on and that user is [unconfirmed](../references/unconfirmed.md): `confirm_email`. |
| Unknown, the email is proven, and its account has `email_confirmed_at` set and `auto_link` 1 | Link it to that account, sign in, send the notice, which names what else opens it: a password, other providers. If the account has another identity of this provider: `account_exists`. |
| Unknown, and the email, proven or claimed, has an account otherwise | `account_exists`. Nothing changes. |
| Unknown, and the email is proven and new | Create the user with it, confirmed by this provider, and the identity. Sign in. |
| Unknown, and no proven email | Create the user with `email` `NULL`, and the identity. Sign in. The claimed address is not stored, not even in a log. The person [adds one](../references/frontend.md#accounts-without-an-email). |

`AUTH_LINK_BY_EMAIL=off` skips the second row.

**`auto_link`** starts as 1. It becomes 0 when an identity is taken out of the account, by unlinking, by a reset or by a first [code](../references/codes.md#whose-account-it-opens), and stays 0: what was taken out must not come back by itself. Linking by hand still works.

**The inbox wins.** `from_mail` is 1 once a mail made the account or took it back: a finished sign-up, a finished reset, a changed email, or a [code](../references/codes.md) that made the account or was the first proof. While it is 0:

- **A reset that finishes** sets it to 1 and, in the same transaction, deletes the account's identities and the old password. Only one stays: when the browser that finishes is signed in to this very account, the provider that opened that session (`auth_session.provider`). The notice names what was taken out.
- **No password and no other email without the inbox.** When a provider confirmed the email, `POST /auth/password` and `POST /auth/email` answer `403 confirm_email` and send the confirm mail, whose link chooses the password.
- **A reset link opens it**, also one made for [an earlier account with the address](../references/unconfirmed.md#what-proves-it).

*Why: an earlier holder of the address may have made the account with a provider that verified it back then. With a password of their own they would stay after their provider is unlinked, and with another email they could take the account along, with everything the owner put in it since. Why the link by email doesn't simply clear what was there: two providers that prove the same address are equally right, so each visit would throw the other out. Only the inbox can tell.*

*Why both sides: an account whose address was never proven may have been made by someone waiting for you. Linking you to it would leave them inside.*

*Why a provider's own "verified" is often not enough: where a company sets its people's addresses, its administrator could name yours.*

## What this costs

- **Providers check an address once.** Someone who lost an address, such as an old one at work, may still have a GitHub account with it. They can come into the account that its new holder has here, without the password, and see and delete what is in it. When the new holder once used a mailed link here, they can also set a password, which stays until a reset, link another provider, which stays until that one is unlinked too, or change the email. The last is for good: a reset from the old address then does nothing, and the mail that tells the owner comes afterwards. The same goes for whoever runs the domain of an address at Google Workspace, Microsoft or gitlab.com, also after buying it. If your app can't live with that, set `AUTH_LINK_BY_EMAIL=off`. Then they can still make an account first with their provider, but your first reset puts them out.
- **A lost inbox can't be changed.** Someone who came with a provider and has no access to that address any more can't set a password or another email here. You have to help them.
- **An account made from the inbox keeps what it had.** Someone who had the address before you, and signed up here by mail, was its owner. If you come into that account later, by a provider or a reset, what they linked stays until you unlink it. The notice names it. With a provider, their password stays too, until you reset it.
- **`account_exists` tells.** With a provider that lets anyone claim any address, one can find out whether it has an account here. Making a second account instead would leave the person with two and no idea why. (It still happens the other way round: when the first account came from a provider that proves no email, nothing connects it to the next.) The [limit](../references/limits.md) on starts slows it down.
- **Without PKCE and `nonce`**, a code stolen before it was used works in the thief's own visit. Dropbox, Facebook, LinkedIn, Notion, TikTok, WeChat and Zoom document neither for a web server.

| Linking | |
|---|---|
| The browser's session is gone, or is another user's than the one who started | `sign_in_expired` |
| The identity is this user's already | Fine. |
| The identity is someone else's, or this user has another account at this provider (also one at a server that is no longer set: unlink it first) | `already_linked` |
| Otherwise | Link it. No new session, and the emails need not match. Send the notice. |

**Errors** go to `AUTH_URL/sign-in?error=<code>`, or for linking to `redirect_url` with `error=<code>` at the end of its query, before any `#`. It takes the place of an `error` that was there; the rest stays as it was written. Only the fixed codes: `sign_in_cancelled` `sign_in_expired` `sign_in_failed` `account_exists` `already_linked` `confirm_email` `too_many_requests`. Nothing the provider or the address said is repeated.

**Unlink.** `DELETE /auth/providers/:provider`: `404 not_found` if it is not linked. `409 last_way_in` when no other way would be left: a password, [a code](../references/codes.md#whose-account-it-opens), or another linked provider that is on now, at the server or tenant that is set now: a part of the id that is a setting, or its `claim`, must be today's value, unless that is one of `any`. In the same transaction, set `auto_link` to 0, set `provider` to `NULL` on the user's sessions that this provider opened, end the user's other sessions and `change_email` tokens, and give this session a new `token_hash` and the browser its new cookie. Everything else about the session stays, so it is no fresher than before. Send the notice. *Why: whoever linked it may still be signed in, perhaps with a copy of this very cookie, and would link it again. Why the `NULL`: another account at the same provider could be linked in its place, and a [first reset](#who-comes-in) would keep that one.*
