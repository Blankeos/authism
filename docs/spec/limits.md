---
title: Limits
description: What is counted, how much is allowed, and how to find the caller's address.
---

Counted in `auth_limit`, in fixed windows, **before** the work, with one statement that adds and reads at once. Over the limit is `429` with `Retry-After`. Count in the order of the table and stop at the first that is full. *Why: one blocked guesser must not fill up the wider ones.* For sign-in, first look at `sign_in_address` without counting and stop if it is full: otherwise a blocked address still writes a row for every new email it tries. The answer is the same whether or not the account exists.

| Key | At most | For |
|---|---|---|
| `sign_in:<email>:<address>` | 5 in 15 minutes | `/auth/sign-in` |
| `sign_in_address:<address>` | 100 in 15 minutes | `/auth/sign-in` |
| `sign_in_email:<email>` | 100 in 24 hours | `/auth/sign-in` |
| `sign_up_address:<address>` | 20 in 1 hour | `/auth/sign-up` with confirmation off |
| `mail_address:<address>` | 20 in 1 hour | sign-up, reset and change email, together |
| `mail:sign_up:<email>` | 5 in 1 hour | `/auth/sign-up` |
| `mail:change_email:<user id>:<email>` | 5 in 1 hour | `/auth/email` |
| `mail:reset_password:<email>` | 5 in 1 hour | reset and confirm mails, **only when one would really go out** |
| `set_password:<who>` | 10 in 1 hour | choosing a password: `/auth/password`, where `<who>` is the user's id, and the finish of a sign-up or reset, where it is the hash of the link |
| `start_address:<address>` | 60 in 15 minutes | `/auth/:provider/start` |

A correct password deletes the first key, for that email from that address. Only a finished reset deletes the third too. *Why not both after a correct password: the owner signing in would hand a guesser a new hundred each time. Why both limits: the first stops one guesser without locking the owner out; the third stops thousands of machines guessing at one account. When it is full, a linked provider and a password reset still work, and that is why mail counts each purpose by itself.* An email in a bad form counts against the address only.

**The reset limit is the one that never answers `429`.** It is counted after the lookup, when there is an account to mail. When it is full, send nothing and answer the same. *Why: counted before, a stranger could use up five resets that send no mail, then take the address, and its owner would get no link at all. This way five resets are five working links in the owner's inbox.* For a new address the user is part of the key. *Why: otherwise anyone with an account could keep others from adding theirs.*

A sign-up counts once, as `sign_up`, whichever mail it leads to.

Nobody guesses the 256 bits of a link, so only a link that works is counted, right before hashing. *Why at all: a hash is slow on purpose, and a thousand at once would hold up everyone else's sign-in. Why not per address or email: nobody else can fill up your own link.* **Every endpoint that hashes has a limit**, also the next one you add.

**The address** is the connection's own. With `AUTH_TRUSTED_PROXIES=n`, n > 0, it is the n-th value from the right of `X-Forwarded-For` (all such headers joined with commas), and the connection's own if there are fewer or it is not an IP address. `X-Forwarded-For` is ignored when n is 0. IPv6 counts by its first 64 bits, written as four groups in lower-case hex without leading zeros, then `::/64`: `2001:db8:0:0::/64`. IPv4 written as IPv6 counts as IPv4. *Why from the right: everything further left was written by whoever sent the request.* Only your proxies may be able to reach the server's port; anyone else who can may claim any address.
