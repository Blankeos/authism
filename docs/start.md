---
title: Start here
description: Run Authism on your machine in a minute, then add it to your app.
---

## Try it

You need [Bun](https://bun.sh). Mail is printed in the terminal.

```sh
git clone https://github.com/Blankeos/authism && cd authism/javascript
bun install
export AUTH_URL=http://localhost:3000 DATABASE_URL=file:app.db
bun run setup && bun run dev
```

Open http://localhost:3000/sign-up. The pages are [one plain HTML file](https://github.com/Blankeos/authism/blob/main/example/index.html).

## Add it with a coding agent

```sh
npx skills add Blankeos/authism
```

Then ask: "Add Authism to this app". The skill holds the code, the tables, the spec and the tests, so the agent needs nothing else.

## Add it yourself

[Add it to your app](/add) has the steps. Expect to copy one folder, make six tables and set two variables.

## Point an agent at these docs

[/llms.txt](/llms.txt) lists every page as plain Markdown.
