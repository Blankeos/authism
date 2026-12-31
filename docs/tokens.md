---
title: JWT add-on
description: Trade a session for a five-minute token that another service can check.
---

For services that check a JWT themselves, such as PowerSync. Sessions stay in the database; this only trades one for a short-lived token. Off unless both settings are there, and then both paths are `404 not_found`.

- `AUTH_TOKEN_KEY` is an Ed25519 seed: `openssl rand -base64 32`. `AUTH_TOKEN_AUDIENCE` is who the tokens are for.
- `POST /auth/token`, signed in: `{"token": "…", "expires_at": …}`. Header `{"alg": "EdDSA", "typ": "JWT", "kid": …}`; claims `iss` = `AUTH_URL`, `aud`, `sub` = user id, `sid` = session id, `iat`, `exp` = 5 minutes later.
- `GET /auth/keys`: `{"keys": [{"kty": "OKP", "crv": "Ed25519", "x": …, "kid": …, "alg": "EdDSA", "use": "sig"}]}`, with `Cache-Control: public, max-age=300`. `kid` is the key's RFC 7638 thumbprint.

A token keeps working until it expires, even after signing out: at most 5 minutes. Never accept one as a session.
