---
title: What it does not cover
description: What is left out, and what no test here can see.
---

Passing the tests means these checks pass, not that nothing can go wrong.

## What was checked

The rules around linking accounts and taking one back were revised on 1 January 2027. **Only the JavaScript version follows them so far.** Rust, Go and Blood passed every check of the rules before, and their fixes are still on the way.

**JavaScript**, on 1 January 2027, passed all 186 tests on PostgreSQL 17, and the 185 that apply on SQLite. Then the code was broken on purpose, one flaw at a time, to see whether the tests notice: they caught 210 of 210 on PostgreSQL and 203 of 203 on SQLite. AI agents reviewed it several times, the last rounds only linking and recovery, each after the fixes of the one before. Everything they found is fixed or written down. The fixes of the last round were tested, but not reviewed afresh.

**The other three** passed the 144 tests there were before on PostgreSQL, and the 143 that apply on SQLite, and were then broken on purpose too:

| | PostgreSQL | SQLite |
|---|---|---|
| Rust, with the revised rules and their 186 tests | 211 of 211 caught | 203 of 203 |
| Go | 160 of 160 | 154 of 154 |
| Blood, on macOS only | 136 of 136 | 132 of 132 |

One of Go's, a deadlock at sign-up, depends on timing: a busy machine can miss it. Two reviews of the Rust version by AI agents found 13 problems, all fixed.

What was left as it is, is written down where it belongs: [what linking by email costs](/spec/providers#what-this-costs), [what unconfirmed emails cost](/spec/unconfirmed), what a full [limit](/spec/limits) does to an account that has only a password, and a Microsoft setting in [the list](/provider-list).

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
