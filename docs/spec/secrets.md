---
title: Secrets
description: How tokens and codes are made, and what the database keeps of them.
---

Session tokens, the tokens in links and invitations, an [app's codes](/spec/apps), `state`, the cookies for a provider and for a code, `nonce` and PKCE verifiers are each 32 bytes from the system's secure random source, in base64url without padding: 43 characters. ◦

Tokens, an app's codes, `state` and the cookie for a provider are stored as the lower-case hex SHA-256 of the 43 characters. *Why not Argon2: 256 random bits cannot be guessed, so a fast hash is enough and can be looked up.* Something else of 43 such characters is only a token nobody has: there is no need to decode it first.

A [code](/spec/codes) is only eight digits, so a plain hash would hide nothing: it is stored as an HMAC with a key that isn't in the database.

Looking a hash up in the database needs no constant-time comparison. Comparing two hashes in memory does. ◦

Never log a token, code, password, cookie or a mail's body. The suite reads your output to check.
