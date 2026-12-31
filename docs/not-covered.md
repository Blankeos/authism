---
title: What it does not cover
description: What is left out, and what no test here can see.
---

Passing the tests means these checks pass, not that nothing can go wrong.

## What was checked

On 31 December 2026 the JavaScript version passed all 144 tests on PostgreSQL 17, and the 143 that apply on SQLite. Then the code was broken on purpose, one flaw at a time, to see whether the tests notice: they caught 161 of 161 on PostgreSQL and 155 of 155 on SQLite. The Go version passed the same tests, and they caught 160 of 160 and 154 of 154. One of those, a deadlock at sign-up, depends on timing: a later run on a busy machine missed it once.

The Blood version passed the same tests on 1 January 2027, on macOS only, and they caught 136 of 136 flaws on PostgreSQL and 132 of 132 on SQLite. The Go version passed them the same day; they caught 154 of 154 flaws on SQLite and 159 of 160 on PostgreSQL. The one missed depends on timing.

Writing the other versions turned up weak spots in the shared rules, around linking accounts and taking one back. The fixes are being checked and are not in the code yet.

Two reviews of the JavaScript version by AI agents found 18 problems. 17 are fixed, and one is [written down](/spec/unconfirmed) as a cost of leaving emails unconfirmed. A third attacked signing in with providers, and then the fixes. What it found is fixed, except for two things that are written down: [what linking by email costs](/spec/providers#what-this-costs), and a Microsoft setting in [the list](/provider-list).

The Rust version passed the same tests on both on 1 January 2027, and they caught 164 of 164 flaws on PostgreSQL and 157 of 157 on SQLite. Two reviews of it by AI agents found 13 problems, all fixed.

No person has audited it yet. Pretend servers play the providers and the mail: [no provider has been tried for real](/provider-list).

## What no test here can see

- Your hosting, your proxy, and your own endpoints
- Whether secrets come from a secure random source
- Whether comparisons in memory take constant time
- How many passwords are hashed at once

The spec marks its share of these with ◦: review them by hand.

## Left out for now

There is room for each of these. None is there yet.

- **Undoing a changed email** from the old address, for some days, would be one more `purpose` in `auth_token`. Until then, someone who takes a session within its first 10 minutes can move the account to their own address, and only you can move it back.
- **Passkeys** get a table of their own keyed by `user_id`, and count as a way in for `last_way_in`.
- **A second step** gets a table for its secret, and a `second_step` token between the password and the session. A half-finished sign-in is never a session.
- **Organisations** refer to `auth_user.id`. Which one is open belongs to the app, not to the session.
- **Signing in with an email code or link** would be one more `purpose` in `auth_token`. Left out because reset already covers a forgotten password, and NIST does not accept email as a way to prove who someone is.
