# What it does not cover

Passing the tests means these checks pass, not that nothing can go wrong.

## What was checked

The rules around linking accounts and taking one back were revised on 1 January 2027, and the endpoints, the tables, codes, phone apps and organizations are new. **All four versions follow all of it**, and passed the same tests on that day: 291 on PostgreSQL, and the 289 that apply on SQLite.

Then each was broken on purpose, one flaw at a time, to see whether the tests notice:

| | Caught on PostgreSQL | On SQLite |
|---|---|---|
| JavaScript | 349 of 349 | 334 of 334 |
| Rust | 345 of 345 | 330 of 330 |
| Go | 330 of 330 | 314 of 314 |
| Blood, on macOS only | 300 of 300 | 289 of 289 |

The last five tests are newer than the flaws planted in Rust, Go and Blood. Some flaws depend on timing, such as a deadlock at sign-up in Go: a busy machine can miss them. On Node, with the [changes for it](../references/javascript.md#on-node), the JavaScript version passed the 256 tests there were a few hours before.

AI agents reviewed every version, each time after the fixes of the review before. What they found is fixed or written down. The fixes of the last reviews were tested, but not reviewed afresh.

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
