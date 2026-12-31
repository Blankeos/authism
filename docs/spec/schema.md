---
title: Tables and secrets
description: The six tables, and how tokens are made and stored.
---

[`schema/postgres.sql`](https://github.com/Blankeos/authism/blob/main/schema/postgres.sql) and [`schema/sqlite.sql`](https://github.com/Blankeos/authism/blob/main/schema/sqlite.sql) are the exact tables: same names, columns and meaning in every language, so one dashboard can read them all. Your own columns go in your own tables, keyed by `auth_user.id`.

- `auth_user.email` is unique, and `NULL` for someone whose provider proved none. An account always has an email or an identity.

- `auth_token.user_id` becomes `NULL` when the user is deleted. *Why the link stays: [someone may delete the account to kill it](/spec/unconfirmed#what-proves-it).*
- Times are whole unix seconds. *Why: a timestamp without a time zone reads back hours off on a server outside UTC, and sessions end early or late.*
- Ids (`auth_user.id`, `auth_session.id`) are 128 random bits or more, in lower-case letters and digits. They are names, not secrets.
- Expired rows are deleted at the start and at least once an hour. ◦ Expiry is always checked when reading, never left to the cleanup.

## Secrets

Session tokens, email link tokens, `state`, the flow cookie, `nonce` and PKCE verifiers are each 32 bytes from the system's secure random source, in base64url without padding: 43 characters. ◦

Tokens, `state` and the flow cookie are stored as the lower-case hex SHA-256 of the 43 characters. *Why not Argon2: 256 random bits cannot be guessed, so a fast hash is enough and can be looked up.*

Looking a hash up in the database needs no constant-time comparison. Comparing two hashes in memory does. ◦

Never log a token, password, `code`, cookie or a mail's body. The suite reads your output to check.
