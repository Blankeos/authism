---
title: Start here
description: One sentence to your coding agent, and what happens after it.
---

## Say this to your agent

Open your app in any coding agent that can run commands, and say:

```text
Add auth to this app using https://github.com/Blankeos/authism
```

You get email, password and Google. Name others to get those instead, or say "just email":

```text
Add auth with GitHub to this app using https://github.com/Blankeos/authism
```

Google stays off, without a button, until you put its two keys in the settings. Your agent says which.

## What it does

It finds your language and database, copies one folder of code, makes six tables, adds `/auth` and the pages, and runs the tests.

It asks only when it has to:

- **Your app already has a sign-in.** Then its users need a plan.
- **Your app is in another language** than JavaScript, TypeScript, Rust, Go or Blood. Then the agent has to write it from [the spec](/spec), which is a much bigger job. In our one try, with Python, that passed the tests on SQLite too.

## See it working

Start your app, open `/sign-up`, and make an account. Reload: you are still signed in.

To see it before touching your app, with [Bun](https://bun.sh):

```sh
git clone https://github.com/Blankeos/authism && bun authism/demo/start.ts
```

Then open http://localhost:4420/sign-up. The mail and the providers are pretend.

## Before you go live

This is an early version: a round of fixes to account linking and recovery is still on its way, so don't put it in a live app yet.

The rest can wait until your app works. Your agent can do it with you.

### Turn on email confirmation

Your app starts with `AUTH_CONFIRM_EMAIL=off`: people type an email and a password, and they are in. While it is off, anyone can register an address that isn't theirs, and without a mail server nobody can reset a password. [More on that](/spec/unconfirmed).

Turn it on before real people depend on their accounts:

1. Set `AUTH_URL` to where people open the app, and `SMTP_HOST` and `SMTP_FROM` to your mail server. [Settings](/spec/settings) has the rest.
2. Remove `AUTH_CONFIRM_EMAIL`.

Accounts made before then confirm their address the next time they sign in. To try it without a mail server, set `AUTH_CONFIRM_EMAIL=terminal`: on your own machine only, each mail is printed where the server runs.

### Add another provider

Adding one later is just asking your agent:

```text
Add Discord sign-in using https://github.com/Blankeos/authism
```

You make the keys at the provider, and put them in two settings. [Providers](/provider-list) has all 34 to pick from.

## When another fits better

- **Better Auth**, if your app is in TypeScript and you'd rather update a package than own the code. It keeps users in your database too, and has passkeys and two-factor sign-in built in. Authism doesn't cover those yet: your agent can add them, but our test won't check them.
- **Clerk**, if you don't want to run auth at all. It comes with ready-made pages and a dashboard for your users.
