---
title: Signing in with a code
description: Eight digits by mail, what guards them, and which account they open.
---

Someone types their email, gets eight digits, and types them on the same page. It is on when `AUTH_CODE_KEY` is set, and needs mail. Otherwise both endpoints answer `404 method_off`.

## Asking for one

`POST /auth/sign-in/code` with `{"email"}`: check the email's form, count it ([limits](/spec/limits)), store the code, set the cookie, answer `{"ok": true}`, and only then send the mail. Never look up whether there is an account: every address gets a code, so nothing can tell.

- **The code** is 8 digits, each of the 100,000,000 equally likely, from the secure random source. ◦ The mail shows it as `1234 5678`. *Why not 6: with these limits, one inbox can get 1,200 guesses a day from someone with many networks. Six digits would fall in about two years, eight in more than two hundred.*
- **The cookie** is `__Host-auth_code` (`auth_code` on `http:`), a secret of its own for each code, with the attributes of [the session's](/spec/sessions) and `Max-Age=600`. [An app](/spec/apps) gets the secret in the answer, as `request`, and sends it back.
- **The row** is one in `auth_token` with `purpose` `sign_in`, no `user_id`, and 10 minutes to live. Its `token_hash` is the hex HMAC-SHA-256, keyed with `AUTH_CODE_KEY`, of the cookie's value and the code together. *Why a key: whoever can read the table could otherwise ask for a code with their own browser, and find the digits by trying them all in a second.*

## Finishing

`POST /auth/sign-in/code/finish` with `{"code"}`. Spaces and dashes in it don't count. In this order:

1. No cookie: `400 invalid_code`.
2. Count the try. A code has five, right or wrong; after that every answer is `invalid_code`. Tries count for the address too, also with a cookie nobody gave out.
3. Find the row by its hash, live and with this purpose. None: `invalid_code`, and nothing else in the answer says why.
4. In one transaction: update the row of the user with that email, or make the user (`email_confirmed_at` now, `from_mail` 1, no name), delete the row of the code (none came back: `invalid_code`, and undo everything), for a new user also the `sign_up` links to that address, and make a session. When somebody else made the same user at that moment, do it once more.
5. Clear the cookie, and answer `{"user": …, "session": …}`.

So a code is a sign-up too, for an address that has no account yet. Such an account has no password until its owner sets one.

## Whose account it opens

The code shows that this person has the inbox right now. What happens to what was in the account before depends on who proved the address until then:

| The account's email | |
|---|---|
| Nobody proved it (`email_confirmed_at` is `NULL`) | [Whoever typed it may be someone else](/spec/unconfirmed). As in a first reset, everything that opened the account goes: the password, its providers [except perhaps one](/spec/providers#who-comes-in), all sessions, and the links but the resets. `email_confirmed_at` and `from_mail` are set, and `auto_link` becomes 0 when a provider went. A notice says what was taken out. |
| Only a provider proved it (`from_mail` is 0) | Sign in, and take nothing out. `from_mail` stays 0, so a password or another email still needs [the link](/spec/providers#who-comes-in). A notice names what else opens the account. |
| Proven from the inbox | Sign in. |

*Why the second row takes nothing out: people who came with Google and once use a code would lose Google. What it costs: [the same as linking by email](/spec/providers#what-this-costs). An earlier holder of the address, who made the account with a provider, still comes in until a reset puts them out.*

**A code is a way in** for `last_way_in`, but only when codes are on and `from_mail` is 1. Turn codes off later, and a reset still gives such an account a password.

A finished reset ends the codes to its address. Nothing else does: they live ten minutes, and only in the browser that asked.
