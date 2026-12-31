---
title: The provider file
description: What each field of data/providers.json means, and how to add a provider.
---

[`data/providers.json`](https://github.com/Blankeos/authism/blob/main/data/providers.json) holds every provider, for every language. The code that follows it knows no provider by name. The suite's pretend providers read the same file.

**An app keeps only the entries it chose, perhaps none.** The whole file is there to pick from. An app's own `providers.json` holds the chosen entries, unchanged, or just `{}`, and the app follows this spec with any of them. So with a short list or an empty one the server starts, and everything that isn't about a provider works as before. For a provider that is not on the list:

- `/auth/methods` doesn't name it, and its paths answer `404 not_found`.
- Its settings do nothing, and none of them stops the server.
- Someone who linked it while it was there still sees it among their `providers` by its id, and can unlink it. It opens nothing any more.

## Going there

| Field | |
|---|---|
| `name` | What people see. |
| `settings` | What the developer fills in besides the client, as `<ID>_<PART>`. With a `default` it may be left out. `{part}` stands for it anywhere in the entry. With a `claim`, the ID token must say the same there, unless the value is one of `any`. Any other value must be a UUID in lower case. *Know when you narrow it later, such as from `common` to `organizations`: people it shuts out may have no other way in.* |
| `authorize`, `params`, `scope`, `fragment` | The address, fixed extra parameters, the scope as this provider writes it, and what goes after `#`. |
| `client_params` | What it calls the client id and secret. Default `client_id` and `client_secret`. |
| `pkce` | Whether to send `code_challenge` and `code_verifier`. `false` only when its docs don't offer it for a web server. |
| `form_post` | It comes back with a form instead of an address. Adds `response_mode=form_post`. |
| `cancelled` | Its own values of `error` for a person who says no, besides `access_denied`. |
| `callback` | What it adds to the callback besides `code`, and is needed later. `name` is read from Apple's `user` field. |

## Trading the code

| Field | |
|---|---|
| `token` | The address. |
| `token_auth` | `body` (default), or `basic`: the header, with id and secret percent-encoded first. |
| `token_style` | `form` (default), `json`, or `query`: a GET with everything in the address. |
| `token_headers`, `token_extras` | Extra headers, and which `callback` fields to send along. |
| `signed_secret` | There is no fixed secret: sign a JWT with ES256 for this audience, from `team_id`, `key_id` and `private_key`, good for 5 minutes. |

## Who it is

| Field | |
|---|---|
| `issuer` | The answer holds an ID token, and its `iss` must be this, or one of these. `{claims.tid}` is taken from the token itself. |
| `nonce` | Whether to send one and demand it back. |
| `discover` | The addresses come from the issuer's [discovery document](#discovery). |
| `requests` | Asked **in the order of the file** with the access token as `Bearer`: `url`, `method`, `headers`, a `json` or `form` body. `bearer: false`: the token is in the address or form instead. `pick`: of a list, the entry with these values. |
| `user_id` | The permanent id. Several, [joined](/spec/providers) with `:`, when one alone is unique only inside a team, or on one server: a provider whose server the developer chooses has that setting as its first part (not Salesforce: its organisation ids are the same on all of its servers). *Why: after a change of server, user 7 there would open the account of user 7 here.* |
| `display_name`, `picture`, `email` | Where they are. Several names are joined with a space. A picture may be an address with `{user.id}` in it. |
| `verified` | When its word proves the email, well enough to **open an account that has it**: every check must hold. Left out: never. |

A path starts with where it was said: `claims.` (the ID token), `token.`, `callback.`, `settings.`, or the name of a request, such as `user.data.0.id`. A key may hold dots itself, so try the whole rest as one key first. Look only at what is really in the answer.

A check is `{"path", "is": [...]}` (one of these, of the same type: `"true"` is not `true`), `{"path", "ends"}` (a text that ends so, in lower case), `{"path"}` alone (a text that isn't empty), or `{"any": [...]}` (one of these checks).

`about` is for people and for the [list](/provider-list): why its word is enough or not, the page that says so, the docs, the day they were read, and whether it was tried for real.

## Discovery

`GET <issuer>/.well-known/openid-configuration`, without the issuer's last `/`. Ask when somebody first needs it, not at start.

- `issuer` must be exactly the setting, and `authorization_endpoint` and `token_endpoint` must be there. `userinfo_endpoint` may be missing: then `user` is the ID token's claims.
- Each address must be `https:`, without a user or a `#`. It may have a query. Keep it, and add yours.
- `token_auth` is `body` when `token_endpoint_auth_methods_supported` lists `client_secret_post`, else `basic`.
- Keep the document in memory, for a day. Then ask again on the side, and go on with the old one until there is a new one.
- **When the issuer is down** and there is nothing kept, a link ends at `/sign-in?error=sign_in_failed` and linking answers `500 internal`, within 10 seconds and logged. Everyone waiting shares that one request, and nobody else waits. Don't keep a failure: the next visit asks again.

## Add one

1. Read the provider's own docs, not another library. Fill in the fields, and `about` with the pages and the day.
2. `verified` needs a sentence in its docs that the provider checked **the email**. A flag about the account is something else.
3. Leave it out when a company's administrator can set the address without having proven its domain, or when the docs are silent. The account then has no email until the person confirms one, which is safe.
4. Put the answer from its docs in [`suite/lib/answers.json`](https://github.com/Blankeos/authism/blob/main/suite/lib/answers.json), with an invented person, and run `bun scripts/skill.ts`. The suite tests it from there.
