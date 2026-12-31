# Authism

*noun.* The belief that you should own your auth.

A small auth backend you copy into your app and keep, instead of a library you depend on. Your tables, your code, no auth package. The rules are the same in every language, and one set of tests checks them all.

**What it does:** sign-up with a confirmed email, passwords, Google, GitHub, password reset, changing email, linking accounts, seeing and ending sessions, limits on guessing, and deleting the account. It is only a backend: bring any frontend.

| | |
|---|---|
| [BELIEFS.md](BELIEFS.md) | What it holds true, and why |
| [SPEC.md](SPEC.md) | Everything it must do: settings, tables, endpoints, limits, what your frontend sends |
| [schema](schema) | The tables, for PostgreSQL and SQLite |
| [suite](suite) | The shared tests: they attack a running server over HTTP |
| [javascript](javascript) | TypeScript on Bun, with Hono and Kysely |
| [example](example/index.html) | Every page an app needs, in one plain HTML file |

Rust, Go and Blood come next.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="cake/cake-dark.svg">
  <img src="cake/cake-light.svg" width="560" alt="A layer cake cut in half. Layers from the top: Page, Routes, Ways in, Sessions, Database. Jam labelled Auth runs through all of them. A key goes down, a cookie comes back up.">
</picture>

Sponge is your stack. Jam is auth. The picture has [its own folder](cake), and nothing in the auth depends on it.

## Try it

You need [Bun](https://bun.sh). Mail is printed in the terminal.

```sh
cd javascript && bun install
export AUTH_URL=http://localhost:3000 DATABASE_URL=file:app.db
bun run setup && bun run dev
```

Open http://localhost:3000/sign-up.

## Use it

Point your coding agent at this repo: "Add Authism to my app, following AGENTS.md". Or do it yourself: [AGENTS.md](AGENTS.md) is short.

## What has been checked

Passing the suite means these checks pass, not that nothing can go wrong. On 31 December 2026 the JavaScript version passed all 84 tests on SQLite and on PostgreSQL 17. To see whether the tests notice mistakes, the code was then broken on purpose, one flaw at a time: they caught 101 of 101 on SQLite and 105 of 105 on PostgreSQL. A separate review by an AI agent found 11 problems, all fixed. No person has audited it yet.

Not checked by any test: your hosting, your proxy, your own endpoints, and the lines marked ◦ in the spec. Real Google, GitHub and mail servers are played by pretend ones.
