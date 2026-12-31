---
title: What it does not cover
description: What is left out, and what no test here can see.
---

Passing the tests means these checks pass, not that nothing can go wrong.

## What was checked

On 31 December 2026 the JavaScript version passed all 98 tests on PostgreSQL 17, and the 97 that apply on SQLite. Then the code was broken on purpose, one flaw at a time, to see whether the tests notice: they caught 129 of 129 on PostgreSQL and 124 of 124 on SQLite.

The Rust version passed the same tests on both that day, and they caught 132 of 132 flaws on PostgreSQL and 126 of 126 on SQLite. An AI agent's review of it found 8 problems, all fixed.

Two reviews of the JavaScript version by AI agents found 18 problems. 17 are fixed, and one is [written down](/spec/unconfirmed) as a cost of leaving emails unconfirmed.

No person has audited it yet. Real Google, GitHub and mail servers are played by pretend ones.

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
