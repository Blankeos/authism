---
title: Requests and answers
description: Checks on every request, the shape of every answer, and the error codes.
---

All paths are `/auth` or start with `/auth/`. Bodies and answers are JSON in UTF-8.

**A request that is not GET or HEAD must** pass these, in this order, before anything else happens:

1. (Not for [the form of a provider](/spec/providers). For [an app](/spec/apps) both must be missing, and that also for `GET`.) `Origin`, if present, equals `AUTH_URL`, and `Sec-Fetch-Site`, if present, is `same-origin` or `none`. Otherwise `403 cross_site`. *Both headers absent is fine: that is a program, not a browser, and holds no one's cookies.*
2. The body, if there is one, is `application/json` (parameters such as `charset` allowed). Otherwise `415 not_json`. *Why: a form on another site cannot send that type.*
3. The body is at most 16 KiB. Otherwise `413 too_large`. Do not trust `Content-Length` alone.
4. It parses to an object whose named fields have the right type. Otherwise `400 invalid_request`. Unknown fields are ignored, and `null` in an optional one counts as left out. A NUL character in a named field is `400 invalid_request`.

*Left to your language, since nothing depends on it:* half an emoji in a string is refused or read as `U+FFFD`, and a name that comes twice is refused or its last value counts. Never a 500.

Give up on a body that takes longer than 10 seconds to arrive. ◦

**When several things are wrong**, the first of these is the answer:

1. the checks above, up to a body that isn't an object
2. `not_found`, `method_off`
3. `invalid_request` for a field
4. `signed_out`, then `sign_in_again`
5. what the account can't do yet: `no_email`, then `confirm_email`
6. `invalid_token`, `invalid_code`
7. `invalid_email`, `weak_password`, then `invalid_request` for a name
8. `too_many_requests`
9. everything that comes after a look at the database, such as `email_taken`

For an [organization](/spec/organizations), being in it comes right after `signed_out` (`not_found`), then the role (`not_allowed`), then `sign_in_again`, then the rest. Accepting an invitation: `signed_out`, `invalid_token`, `other_email`, `confirm_email`. A code's try is counted before `invalid_code`.

GET changes nothing for the person, except on the way to a provider and back: it only notes when a session was last used. An id in a path that doesn't look like yours is `not_found`, also for someone who isn't signed in. A provider's name is no such id: unlinking one that nobody knows is `signed_out` first. Never send CORS headers.

**Success** is `200` with the object shown, or `{"ok": true}` where none is shown. **Failure** is:

```json
{ "error": { "code": "invalid_credentials", "message": "That email and password don't match." } }
```

An [app](/spec/apps) also gets `"token"` when its session is new or has a new one. Codes are fixed; messages are for people and may be reworded or translated.

| Status | Codes |
|---|---|
| 400 | `invalid_request` `invalid_email` `weak_password` `invalid_token` `invalid_code` |
| 401 | `signed_out` `invalid_credentials` |
| 403 | `cross_site` `sign_in_again` `confirm_email` `not_allowed` `other_email` |
| 404 | `not_found` `method_off` |
| 409 | `email_taken` `last_way_in` `no_email` `already_linked` `last_owner` `already_member` |
| 413, 415 | `too_large`, `not_json` |
| 429 | `too_many_requests`, with `Retry-After` in seconds |
| 500 | `internal`, and nothing about what went wrong. A server with too much to do may answer 503 anywhere |

Every answer under `/auth` has `Cache-Control: no-store`, except the public keys.

**The user** and **a session** always look like this:

```json
{ "id": "…", "email": "ana@example.com", "email_confirmed": true, "name": "Ana", "picture": null, "created_at": 1798700000,
  "has_password": true, "providers": ["github", "google"] }
```
```json
{ "id": "…", "created_at": 1798700000, "last_used_at": 1798700000, "expires_at": 1799304800,
  "ip": "203.0.113.7", "user_agent": "Mozilla/5.0 …", "current": true }
```

`email`, `name` and `picture` may be `null`. Without an email, `email_confirmed` is `false`. `providers` is sorted. `ip` and `user_agent` may be `null`; in the user agent, bytes that are not UTF-8 are replaced with `U+FFFD` (one or more: your language decides), and it is cut at 400 characters (code points, not bytes).

**A name** is optional: 1 to 100 characters after trimming, no control characters (Unicode `Cc`), otherwise `400 invalid_request`. A provider's name is cleaned and cut to fit instead. It is what someone typed: escape it wherever you show it.
