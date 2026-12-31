---
title: Sessions and cookies
description: Cookie names and attributes, how long a session lives, and what fresh means.
---

The cookie is `__Host-auth_session` with `Path=/; HttpOnly; Secure; SameSite=Lax`, no `Domain`, and `Max-Age` up to `expires_at`. When `AUTH_URL` is `http:` it is `auth_session` without `Secure`. *Why `__Host-`: a subdomain or a plain-http page cannot plant one.*

- **Signing in always makes a new session** with a new token, and deletes the session the browser's cookie named, if any. A token the server did not make is never accepted or adopted.
- **It remembers what opened it** in `provider`: the provider's id, or `NULL` for a password, a link or a code. A session that takes another's place, after a new password or email, keeps the value. Unlinking keeps the session and only gives it a new token.
- **It ends** 7 days after it was last used, and 30 days after it was made whatever happens: `expires_at = min(now + 7 days, created_at + 30 days)`. *Why 30: NIST asks for a sign-in at least that often.*
- **Using it** (any `/auth` request that reads it, or your app's own check) updates `last_used_at` and `expires_at`, at most once an hour, and sends the cookie again when it does.
- **A session is fresh** for 10 minutes after it was made. Actions marked *fresh* below answer `403 sign_in_again` otherwise. The page then asks the person to sign in again, the way they always do, which makes a new session. *Why not "current password": people who only use Google have none, and one rule is easier to get right.*

**A [phone app](/spec/apps)** sends the same token as `Authorization: Bearer …` instead, and gets a new one in the answer. The rules above are the same.

A cookie that names no live session counts as signed out. Leave it alone: clearing it could remove the new one that another tab just got.
