---
title: Start here
description: Run Authism on your machine in a minute, then add it to your app.
---

## See it

You need [Bun](https://bun.sh), and no keys or accounts:

```sh
git clone https://github.com/Blankeos/authism && cd authism
bun demo/start.ts
```

Open http://localhost:4420/sign-up. The providers and the mail are pretend. Beside each page you see the request, the answer, the cookie, and how deep into the cake it went. [What to try](https://github.com/Blankeos/authism/blob/main/demo/README.md).

## Put it in your app

A coding agent can do it, or [do it yourself](/add): copy one folder, run one file for the tables, mount one route. Two settings are enough for the first run:

```sh title=".env"
DATABASE_URL=file:app.db
AUTH_CONFIRM_EMAIL=off
```

People sign up with an email and a password and are in. No mail server, no keys.

## Then turn on email confirmation

While it is off, an address is only what someone typed: anyone can register yours, and without a mail server there is no password reset. When you have a mail server, [turn it on](/add#turn-on-email-confirmation). [What it costs until then](/spec/unconfirmed).

## With a coding agent

```sh
npx skills add Blankeos/authism
```

Then ask: "Add Authism to this app". The skill holds the code, the tables, the spec and the tests, so the agent needs nothing else.

## Point an agent at these docs

[/llms.txt](/llms.txt) lists every page as plain Markdown.
