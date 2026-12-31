---
title: Unconfirmed emails
description: Letting people in before they prove their email, what that costs, and how to turn it back on.
---

By default nobody gets an account before their inbox, Google or GitHub has vouched for the address. `AUTH_CONFIRM_EMAIL=off` lets people in with an email and a password straight away, with no mail settings at all. It is fine for a first version, and allowed in production.

## What you lose while it is off

- Anyone can register an address that isn't theirs, and its real owner then finds it taken.
- Sign-up tells whether an address has an account: `409 email_taken`.
- Without mail settings there is no password reset, and no way to change an email.

## What it never becomes

`auth_user.email_confirmed_at` is `NULL` until the address is proven, and the user object says `"email_confirmed": false`. Such an address is only what someone typed:

- It never links or opens anything. Google or GitHub with the same address gets `account_exists`, in both modes. *Why not let the verified one in: it would share the account with whoever made it.*
- It gets no notices: they may reach a stranger.
- Your app must not trust it either: no invitations, no access by domain, nothing that says "this is them".

## What proves it

Finishing a sign-up or reset link, finishing an email change (for the new address), or a new account from Google or GitHub.

**When a reset proves an address for the first time**, the account may have been someone else's until then. Besides the password, every session and every token, also delete its linked identities, in the same transaction. If your app hands out keys of its own, end those too when `email_confirmed` becomes true.

## Turning it on later

It needs only the setting, and nothing in the database changes:

- Sessions that are open stay open until they end by themselves, 30 days at most.
- An unconfirmed account that signs in with the right password, or with a linked Google or GitHub, gets no session. Answer `403 confirm_email`, or go to `/sign-in?error=confirm_email`, and send the confirm mail: a `reset_password` link, so that whoever holds the inbox chooses the password. *Why not a link that only confirms: the real owner would click it, and the password of whoever registered their address would start to work.*
- That mail counts as a reset in the [limits](/spec/limits). When they are full, send nothing and answer the same.
- `POST /auth/sign-up` for such an address sends the confirm mail too, not "you already have an account".
