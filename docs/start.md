---
title: Start here
description: Run Authism on your machine in a minute, then add it to your app.
---

## Try it

You need [Bun](https://bun.sh), and no keys or accounts:

```sh
git clone https://github.com/Blankeos/authism && cd authism
bun demo/start.ts
```

Open http://localhost:4420/sign-up. Google, GitHub and mail are pretend. Beside each page you see the request, the answer, the cookie, and how deep into the cake it went. [What to try](https://github.com/Blankeos/authism/blob/main/demo/README.md).

## Add it with a coding agent

```sh
npx skills add Blankeos/authism
```

Then ask: "Add Authism to this app". The skill holds the code, the tables, the spec and the tests, so the agent needs nothing else.

## Add it yourself

[Add it to your app](/add) has the steps. Expect to copy one folder, make six tables and set two variables.

## Point an agent at these docs

[/llms.txt](/llms.txt) lists every page as plain Markdown.
