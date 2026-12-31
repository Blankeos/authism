---
title: Limits
description: What is counted, how much is allowed, and how to find the caller's address.
---

Counted in `auth_limit`, in fixed windows, **before** the work. First look, and refuse without writing when it is full. *Why: one blocked address must not keep the database busy.* Then count, with one statement that adds and reads at once: the look alone would let many through at the same moment. Over the limit is `429` with `Retry-After`, or [the sign-in page](/spec/providers) for a link to a provider. For one endpoint, count in the order of the table and stop at the first that is full. *Why: one blocked guesser must not fill up the wider ones.* For sign-in and for a try at a code, look at `sign_in_address` before all: otherwise a blocked address still writes a row for every new email it tries. A try at a code that is over its five still counts for the address. The answer is the same whether or not the account exists.

| Key | At most | For |
|---|---|---|
| `sign_in:<email>:<address>` | 5 in 15 minutes | `/auth/sign-in` |
| `code:<hash of the cookie>` | 5 in 10 minutes | `/auth/sign-in/code/finish`. Full: `400 invalid_code`, not `429` |
| `sign_in_address:<address>` | 100 in 15 minutes | `/auth/sign-in` and `/auth/sign-in/code/finish`, together |
| `sign_in_email:<email>` | 100 in 24 hours | `/auth/sign-in` |
| `sign_up_address:<address>` | 20 in 1 hour | `/auth/sign-up` with confirmation off |
| `mail_address:<address>` | 20 in 1 hour | sign-up, reset, codes, change email, and [confirm mails](/spec/unconfirmed), together. When it is full, a confirm mail is not sent and the answer stays `403 confirm_email` |
| `mail:sign_in:<email>:<address>` | 5 in 1 hour | `/auth/sign-in/code` |
| `mail:sign_in:<email>` | 10 in 1 hour | `/auth/sign-in/code` |
| `mail:change_email:<user id>:<email>` | 5 in 1 hour | `/auth/email` |
| `mail:sign_up:<email>` | 5 in 1 hour | mails with a sign-up link |
| `mail:reset_password:<email>` | 5 in 1 hour | mails with a reset link: reset and confirm |
| `mail:account_exists:<email>` | 5 in 1 hour | "you already have an account" |
| `set_password:<who>` | 10 in 1 hour | choosing a password: `/auth/password`, where `<who>` is the user's id, and the finish of a sign-up or reset, where it is the hash of the link |
| `organization:<user id>` | 20 in 24 hours | making an organization |
| `mail:invitation:<user id>:<email>` | 5 in 1 hour | inviting one address, to any organization |
| `invite:<user id>` | 50 in 24 hours | inviting |
| `invite_address:<address>` | 100 in 24 hours | inviting |
| `start_address:<address>` | 60 in 15 minutes | going to a provider: `GET /auth/sign-in/:provider`, and `GET` and `POST /auth/providers/:provider`, together |

A correct password deletes `sign_in:<email>:<address>`. Only a finished reset deletes `sign_in_email:<email>` too, and `mail:reset_password:<email>`, because the other links are gone with it. *Why not both after a correct password: the owner signing in would hand a guesser a new hundred each time. Why both limits: `sign_in:…` stops one guesser without locking the owner out; `sign_in_email` stops thousands of machines guessing at one account. When it is full, a linked provider still works, and so does a password reset, which is why mail counts each purpose by itself. What it costs: someone with twenty networks can fill it again before the owner has typed the new password, and keep an account that has only a password shut for as long as they go on.* An email in a bad form counts against the address only.

**A code** is counted openly, before the work: every address gets one, so a `429` doesn't tell whether there is an account. It can tell that codes were asked for there within the hour. A correct code deletes `mail:sign_in:<email>:<address>`. *Why two: one stranger can't use up the owner's codes. Someone with two networks can, for an hour at a time. A reset still works then.*

**The limits `mail:sign_up`, `mail:reset_password` and `mail:account_exists` never answer `429`.** Count them after the lookup, by the mail that would really go out. When one is full, send nothing and answer the same. A link and its count are saved in one transaction, or neither is. It counts from then on, also when the mail server fails after that. *Why: an owner who gets no link must never be the one who is counted. Otherwise a stranger who only knows an address uses up mails that hold no link, or that nobody gets, and shuts its owner out. This way five resets are five working links in the owner's inbox.*

For a new address the user is part of the key. *Why: otherwise anyone with an account could keep others from adding theirs.*

**What stays counted:** the reset links of a deleted account still count, for up to an hour from the first, if the address signs up again. That goes for all five too, when an earlier holder of the address asked for them and then deleted the account: its next owner can sign up and in, but gets no reset link until the hour is over. *Why: clearing them would let someone make and delete accounts to send an inbox mail without end. The new owner has just chosen a password, so the hour costs them little.*

Nobody guesses the 256 bits of a link or of [an app's code](/spec/apps), so only a link that works is counted, right before hashing. *Why at all: a hash is slow on purpose, and a thousand at once would hold up everyone else's sign-in. Why not per address or email: nobody else can fill up your own link.* **Every endpoint that hashes has a limit**, also the next one you add.

**Notices have no limit.** Someone who is in an account can fill its inbox with them by linking and unlinking, as fast as `start_address` lets them. *Why not: the one that is left out could be the one that matters.*

**The address** is the connection's own. With `AUTH_TRUSTED_PROXIES=n`, n > 0, it is the n-th value from the right of `X-Forwarded-For` (all such headers joined with commas), and the connection's own if there are fewer or it is not an IP address. `X-Forwarded-For` is ignored when n is 0. IPv6 counts by its first 64 bits, written as four groups in lower-case hex without leading zeros, then `::/64`: `2001:db8:0:0::/64`. IPv4 written as IPv6 counts as IPv4. *Why from the right: everything further left was written by whoever sent the request.* Only your proxies may be able to reach the server's port; anyone else who can may claim any address.
