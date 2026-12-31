# Settings

Spaces around a value are not part of it. An empty value counts as not set.

| Name | What it is |
|---|---|
| `DATABASE_URL` | **Needed.** `postgres://…` or `file:path/to/app.db` for SQLite. Support at least one. |
| `AUTH_URL` | Where people open the app: `https://app.example.com`. An origin only, as a browser writes it: no path, no trailing slash, lower case, and no `:443` or `:80`. **Needed** once mail or a provider is set. Until then it is `http://localhost:PORT` (3000). |
| `AUTH_CONFIRM_EMAIL` | `on` (default), `off`, or `terminal`. See [Unconfirmed emails](../references/unconfirmed.md). |
| `<ID>_CLIENT_ID`, `<ID>_CLIENT_SECRET` | *Both or neither.* Turns a provider on: `GOOGLE_CLIENT_ID`, `GITHUB_CLIENT_ID` and so on. A few need [more](../references/provider-list.md). Callback to register: `AUTH_URL/auth/sign-in/<id>/callback` |
| `AUTH_LINK_BY_EMAIL` | `on` (default) or `off`. Whether a provider that is sure of an email may [open the account that has it](../references/providers.md#who-comes-in). |
| `SMTP_HOST`, `SMTP_FROM` | **Needed**, unless `AUTH_CONFIRM_EMAIL` is `off` or `terminal`. Turns mail on. `SMTP_HOST` is a name or an IP address; IPv6 may have brackets, which are not part of it. `SMTP_FROM` is `Name <address>` or an address. |
| `SMTP_PORT` | Default 587, or 465 with `SMTP_TLS=tls`. |
| `SMTP_TLS` | `starttls` (default, and the server must offer it), `tls`, or `none`. |
| `SMTP_USER`, `SMTP_PASSWORD` | *Both or neither.* If the mail server asks for them. |
| `AUTH_CODE_KEY` | Turns [signing in with a code](../references/codes.md) on. 32 random bytes in base64: `openssl rand -base64 32`. Changing it ends the codes that are out. |
| `AUTH_APP_URLS` | Where [a phone app](../references/apps.md#the-apps-address) may be sent back to: whole addresses with commas between them. Empty by default. |
| `AUTH_ORGANIZATIONS` | `off` (default) or `on`. See [Organizations](../references/organizations.md). Its tables must be there. |
| `AUTH_TRUSTED_PROXIES` | How many of your own proxies stand in front. Default 0. See [Limits](../references/limits.md). |
| `AUTH_TOKEN_KEY`, `AUTH_TOKEN_AUDIENCE` | *Both or neither.* Turns the [token add-on](../references/tokens.md) on. |
| `PORT`, `HOST` | Where a standalone server listens. The suite sets `PORT`. `HOST` is `127.0.0.1` unless you say otherwise. |
| `AUTH_TEST_PROVIDERS` | For tests: one server that plays every provider. |

The server **must not start**, and must exit with an error that names the variable and never prints a secret value, when:

- a needed one is missing, or `DATABASE_URL` can't be read as an address (a `/`, `?`, `#` or `@` in its password must be percent-encoded);
- one is set without its partner, any `SMTP_…` without `SMTP_HOST`, or a provider has any of its settings but not all it needs. An optional one alone counts: `MICROSOFT_TENANT` without a client is a mistake;
- a provider's setting is not what it should be: `…_ISSUER` an `https:` address, `OIDC_NAME` 1 to 100 characters without control characters, `APPLE_PRIVATE_KEY` a P-256 key in PEM (`\n` allowed for line breaks), `MICROSOFT_TENANT` one of its three words or a tenant's id in lower case, the others only letters, digits, `.`, `_` and `-`. *Why: they become part of an address;*
- `AUTH_LINK_BY_EMAIL` is anything but `on` or `off`;
- `AUTH_CONFIRM_EMAIL` is `on`, set or by default, and there is no `SMTP_HOST`. The error must name `AUTH_CONFIRM_EMAIL=off` as the way out: missing mail settings never turn confirmation off by themselves;
- `AUTH_CONFIRM_EMAIL` is anything but `on`, `off` or `terminal`, or is `terminal` with an `https:` `AUTH_URL` or with `SMTP_HOST` set;
- `AUTH_URL` is not an origin, or is `http:` for anything but `localhost`, `127.0.0.1` or `[::1]`;
- `SMTP_TLS=none` or `AUTH_TEST_PROVIDERS` points anywhere but this machine, or is set while `AUTH_URL` is `https:`. *Why: a pretend Google lets anyone be anyone, so it must not be possible to leave one on in production;*
- `AUTH_TRUSTED_PROXIES` is not a whole number from 0 up, or `AUTH_TOKEN_KEY` or `AUTH_CODE_KEY` is not 32 bytes in base64;
- an address in `AUTH_APP_URLS` is [not whole or not an app's](../references/apps.md#the-apps-address);
- `AUTH_CODE_KEY` is set and there is no mail, or `AUTH_ORGANIZATIONS` is anything but `on` or `off`.

**`terminal`** is `on` for your own machine: each mail is printed instead of sent.

**Without mail**, which only happens with `off`, reset, changing an email and inviting answer `404 method_off`; everything else works. With `off`, say so in one line when starting, and nowhere else.
