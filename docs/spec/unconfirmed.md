---
title: Unconfirmed emails
description: Letting people in before they prove their email, what that costs, and how to turn it back on.
---

By default nobody gets an account before an inbox or an account at a provider is proven. `AUTH_CONFIRM_EMAIL=off` lets people in with an email and a password straight away, with no mail settings at all. It is fine for a first version, and allowed in production.

## What you lose while it is off

- Anyone can register an address that isn't theirs, and its real owner then finds it taken.
- Sign-up tells whether an address has an account: `409 email_taken`.
- Without mail settings there is no password reset, and no way to change an email. A stranger guessing on purpose can then also shut the password sign-in of an account for up to a day ([limits](/spec/limits)), with no way around it unless a provider is linked.

## What it never becomes

`auth_user.email_confirmed_at` is `NULL` until the address is proven, and the user object says `"email_confirmed": false`. Such an address is only what someone typed:

- It never links or opens anything. A provider with the same address gets `account_exists`, in both modes, however sure it is. *Why not let it in: it would share the account with whoever made it.*
- It gets no notices: they may reach a stranger.
- Your app must not trust it either: no invitations, no access by domain, nothing that says "this is them".

## What proves it

Finishing a sign-up or reset link, finishing an email change (for the new address), or a new account from a provider that proves the address.

**When a reset proves an address for the first time**, the account may have been someone else's until then. Besides the password, every session and every token, also delete its linked identities, in the same transaction, [except perhaps one](/spec/providers#who-comes-in). What the account holds stays, and may be a stranger's: its `name`, and everything in your own tables. An account that a provider started can hold the same surprise. So when `auth_user.from_mail` becomes 1, end whatever your app gave out that still opens something, such as API keys, invitations, webhooks and shares.

**While `from_mail` is 0 its `reset_password` tokens stay** when something else ends the user's tokens, such as a new password or an unlink. They outlive a deleted account too. And when the account moves to another email, they stay with the old address: set their `user_id` to `NULL` first. So a reset link opens the account that has the link's address if it is the one the link was made for, **or if its `from_mail` is 0**. *Why: whoever took the address could otherwise kill each link before its real owner opens it, also by deleting the account and making it again. What it costs: for the hour a link lives, someone who had the inbox before can open the account that its new holder made with a provider meanwhile.*

## Turning it on later

It needs only the setting, and nothing in the database changes:

- Sessions that are open stay open until they end by themselves, 30 days at most. `POST /auth/password` would make a new one, so for an unconfirmed account it answers `403 confirm_email` and sends the confirm mail, like signing in.
- An unconfirmed account that signs in with the right password, or with a linked provider, gets no session. Answer `403 confirm_email`, or go to `/sign-in?error=confirm_email`, and send the confirm mail: a `reset_password` link, so that whoever holds the inbox chooses the password. *Why not a link that only confirms: the real owner would click it, and the password of whoever registered their address would start to work.*
- That mail counts as a reset in the [limits](/spec/limits).
- `POST /auth/sign-up` for such an address sends the confirm mail too, not "you already have an account".
