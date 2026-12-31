---
title: Your frontend
description: The pages you bring, what they send, and what to do with each answer.
---

Authism is a backend. Any frontend works, in any framework or none: it calls the [endpoints](/spec/endpoints) and brings these pages. [`demo/site`](https://github.com/Blankeos/authism/tree/main/demo/site) does all of it in plain files, which any backend can serve: a file when its name matches, `index.html` for every other path outside `/auth`.

## The pages

| Path in your app | What it does |
|---|---|
| `/sign-in` | Asks for email and password, offers what `/auth/methods` says is on. Shows `?error=<code>` in your own words, and never prints the raw value. |
| `/sign-up`, `/reset-password` | Ask for the email, then say "check your inbox", whatever happens. When `/auth/methods` says `"confirm_email": false`, sign-up asks for a password too and the person is in. |
| `/sign-up/finish`, `/reset-password/finish` | Read `token` after the `#`, then remove it from the address bar. Ask `/auth/link` which address it is for and show it. Act only when the person presses the button. |
| `/change-email/finish` | The same, signed in. When signed out, send them to sign in and come back with the token. |
| `/invitation` | Only with [organizations](/spec/organizations). Reads `token` like the others and asks `/auth/invitation` what it is for. When nobody is signed in with that address, has them sign in or up first, keeping the token. Joins when the person presses the button. |
| `/account`, or any path you like | Password, email (which may be missing), linked providers, sessions, and deleting the account. The demo has it at `/`. Linking a provider needs `redirect_url` set to this page: without it the person lands on `/`. When you copy the demo's pages, set `ACCOUNT` and `HOME`, where signing in ends up, at the top of `app.js`. |

## Calling

From the same origin as `AUTH_URL`, with `fetch` as it comes: the browser sends the cookie and the headers by itself. Send `Content-Type: application/json`. The session cookie is `HttpOnly`: ask `GET /auth` who is signed in, never look for the cookie.

## Reading the answer

Decide on `error.code`, never on `message`.

| When you get | Do |
|---|---|
| `signed_out` | Go to `/sign-in`. |
| `sign_in_again` | Ask them to sign in again, with their password or their provider, check that it is still the same account, then repeat what they were doing. |
| `confirm_email` | Say a mail is on its way: they confirm the address by choosing a password. Also when someone who came with a provider sets their first password or changes their email. They choose a password after opening that mail, best in the same browser, which keeps the provider linked. |
| `invalid_code` | Say the code is wrong or old, let them try again, and offer to send another. After five tries only another one helps. |
| `last_owner` | They are the only owner left of an [organization](/spec/organizations). Make someone else one, or delete it. |
| `invalid_token` | Say the link is old or already used, and offer a new one. |
| `too_many_requests` | Say how long to wait, from `Retry-After`. As `?error=` on `/sign-in`, say to wait a few minutes. |
| `account_exists` | Say that address already has an account, and that this provider can't open it: sign in the usual way, then link the provider in the account settings. |
| `no_email` | They set a password but have no email yet. Ask for one first. |

## Providers

Show a button for each entry of `providers` in `/auth/methods`, and nothing when it is empty: its `name`, and its `id` for the address. It is a plain link:

```html
<a href="/auth/sign-in/google?redirect_url=/inbox">Continue with Google</a>
```

Make it a real link, never a `fetch` or a router's own link component. The person comes back to `redirect_url`, or to `/sign-in?error=…`. A link to it on another site, a mail read in the browser included, leads to `/sign-in` instead.

To link one to the account they have, POST to `/auth/providers/google`, then `location.assign(url)`. Many providers have rules for how their button looks.

## Codes

When `/auth/methods` says `"code": true`, offer to send one: ask for the email, POST it to `/auth/sign-in/code`, then show a field for the eight digits with `inputmode="numeric"` and `autocomplete="one-time-code"`, on the same page. The code only works in the browser that asked. An address without an account gets one this way, so the same page is a sign-up.

## Accounts without an email

Most providers tell no email, or their word for it isn't [good enough](/provider-list). `user.email` is `null` then. Offer to add one on the account page, with the same `/auth/email` as changing it: once the link in the mail is opened, they can also set a password, and get mails about their account. Ask right after the first sign-in only if your app can't do without.

## Headers

Send these with every page, so that no other site can frame it and no script from elsewhere runs:

```
Content-Security-Policy: default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

The first also stops inline scripts and styles: move them into files. Loosen it only for what the app really loads.

A page with a plain HTML form that posts by itself needs `Referrer-Policy: same-origin` instead. With `no-referrer` the browser sends `Origin: null`, and the cross-site check refuses the app's own form. Keep `no-referrer` on the pages whose address holds a token.

## Passwords

Offer to show what is typed, let people paste, use `autocomplete="username"`, `"current-password"` and `"new-password"`, and send `password.normalize("NFC")`.

## Your own endpoints

They find the user with the same session check, and those that change things need the same cross-site check as `/auth`. Both answer with an error as JSON: a page that the server makes sends signed-out people to `/sign-in` itself.
