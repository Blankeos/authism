# What it does not cover

Passing the tests means these checks pass, not that nothing can go wrong.

## What was checked

The rules around linking accounts and taking one back were revised on 1 January 2027, and the endpoints, the tables, codes, phone apps and organizations are new. **Only the JavaScript and Go versions follow all of it so far.** Rust and Blood passed every check of the rules before, and the rest is still on the way.

**JavaScript**, on 1 January 2027, passed all 284 tests on PostgreSQL 17, and the 282 that apply on SQLite. On Node, with the [changes for it](../references/javascript.md#on-node), it passed the 256 there were a few hours before. Then the code was broken on purpose, one flaw at a time, to see whether the tests notice: they caught 320 of 320 on SQLite, and 335 of 335 on PostgreSQL before the last changes to the tests. AI agents reviewed it several times, the last rounds only linking and recovery, then codes, organizations and phone apps, each after the fixes of the one before. Everything they found is fixed or written down. The fixes of the last round, and those from a review of the Blood version that applied here too, were tested, but not reviewed afresh.

**Go**, on 1 January 2027, passed all 284 tests on PostgreSQL 18, and the 282 that apply on SQLite. The [one command](../references/testing.md) passed too, twice on each, first without a config and then with two providers, organizations and a phone app. An AI agent reviewed the new parts afresh. What it found is fixed or settled in the spec. The fixes were tested, but not reviewed afresh.

**Rust and Blood** passed the 144 tests there were before on PostgreSQL, and the 143 that apply on SQLite. All three were then broken on purpose too, Go with the rules as they are now, before the last changes to the tests:

| | PostgreSQL | SQLite |
|---|---|---|
| Rust | 164 of 164 caught | 157 of 157 |
| Go | 323 of 323 | 307 of 307 |
| Blood, on macOS only | 136 of 136 | 132 of 132 |

One of Go's, a deadlock at sign-up, depends on timing: a busy machine can miss it. Two reviews of the Rust version by AI agents found 13 problems, all fixed.

What was left as it is, is written down where it belongs: [what linking by email costs](../references/providers.md#what-this-costs), [what unconfirmed emails cost](../references/unconfirmed.md), what a full [limit](../references/limits.md) does to an account that has only a password, and a Microsoft setting in [the list](../references/provider-list.md).

No person has audited it yet. Pretend servers play the providers and the mail: [no provider has been tried for real](../references/provider-list.md).

## What no test here can see

- Your hosting, your proxy, and your own endpoints
- A real phone. The tests play an app over HTTP. Nobody has tried an iPhone, an Android phone or the [Flutter example](../references/apps.md#example-flutter) yet, nor what their browsers send
- Whether secrets come from a secure random source
- Whether comparisons in memory take constant time
- How many passwords are hashed at once

The spec marks its share of these with ◦: review them by hand.

## Left out for now

There is room for each of these. None is there yet.

- **Undoing a changed email** from the old address, for some days, would be one more `purpose` in `auth_token`. Until then, someone who takes a session within its first 10 minutes can move the account to their own address, and only you can move it back.
- **Passkeys** get a table of their own keyed by `user_id`, and count as a way in for `last_way_in`.
- **A second step** gets a table for its secret, and a `second_step` token between the password and the session. A half-finished sign-in is never a session.
- **Signing in by clicking a link** in a mail. A [code](../references/codes.md) does the same, and stays in the browser that asked. NIST accepts neither as a way to prove who someone is, because email isn't tied to a device. A code is as safe as the inbox.
