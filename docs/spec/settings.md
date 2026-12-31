---
title: Settings
description: Environment variables, and when the server must refuse to start.
---

Environment variables. An empty value counts as not set.

| Name | Needed | What it is |
|---|---|---|
| `DATABASE_URL` | yes | `postgres://…` or `file:path/to/app.db` for SQLite. Support at least one. |
| `AUTH_URL` | yes | Where people open the app: `https://app.example.com`. An origin only: no path, no trailing slash. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | together | Turns Google on. Callback to register: `AUTH_URL/auth/google/callback` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | together | Turns GitHub on (an OAuth App). Callback: `AUTH_URL/auth/github/callback` |
| `SMTP_HOST`, `SMTP_FROM` | together | Turns mail on. `SMTP_FROM` is `Name <address>` or an address. |
| `SMTP_PORT` | no | Default 587, or 465 with `SMTP_TLS=tls`. |
| `SMTP_TLS` | no | `starttls` (default, and the server must offer it), `tls`, or `none`. |
| `SMTP_USER`, `SMTP_PASSWORD` | together | If the mail server asks for them. |
| `AUTH_TRUSTED_PROXIES` | no | How many of your own proxies stand in front. Default 0. See [Limits](/spec/limits). |
| `AUTH_TOKEN_KEY`, `AUTH_TOKEN_AUDIENCE` | together | Turns the [token add-on](/tokens) on. |
| `PORT`, `HOST` | no | Where a standalone server listens. The suite sets `PORT`. `HOST` is `127.0.0.1` unless you say otherwise. |
| `GOOGLE_ISSUER`, `GITHUB_URL`, `GITHUB_API_URL` | no | For tests: pretend providers. |

The server **must not start**, and must exit with an error that names the variable and never prints a secret value, when:

- a needed one is missing, or `DATABASE_URL` can't be read as an address (a `/`, `?`, `#` or `@` in its password must be percent-encoded);
- one is set without its partner;
- `AUTH_URL` is not an origin, or is `http:` for anything but `localhost`, `127.0.0.1` or `[::1]`;
- `SMTP_TLS=none` or a test provider address points anywhere but this machine;
- `AUTH_TRUSTED_PROXIES` is not a whole number from 0 up, or `AUTH_TOKEN_KEY` is not 32 bytes in base64.

**Without mail**, sign-up, reset and changing an email answer `404 method_off`; everything else works. One exception for development: when `AUTH_URL` is `http:` and mail is off, print each mail to the terminal and treat mail as on.
