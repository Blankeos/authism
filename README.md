# 🍰 Authism

*noun.* The belief that you should own your auth. **[Read the docs](https://authism.pages.dev)**

A small auth backend you copy into your app and keep, instead of a library you depend on. Your tables, your code, no auth package. The rules are the same in every language, and one set of tests checks them all.

**What it does:** sign-up with a confirmed email, passwords, 34 providers such as Google, GitHub and Apple, password reset, changing email, linking accounts, seeing and ending sessions, limits on guessing, and deleting the account. It is only a backend: bring any frontend.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/%5Bimages%5D/cake-dark.svg">
  <img src="docs/%5Bimages%5D/cake-light.svg" width="560" alt="A layer cake cut in half. Layers from the top: Page, Routes, Ways in, Sessions, Database. Jam labelled Auth runs through all of them. A key goes down, a cookie comes back up.">
</picture>

Sponge is your stack. Jam is auth. The picture has [its own folder](cake), and nothing in the auth depends on it.

## Languages

| Language | Built with | Code | Guide |
|---|---|---|---|
| 🟨 JavaScript | TypeScript on Bun, Hono, Kysely | [`javascript`](javascript) | [Read](docs/javascript.md) |
| 🦀 Rust | axum, sqlx | [`rust`](rust) | [Read](docs/rust.md) |
| 🐹 Go | The standard library, pgx | [`go`](go) | [Read](docs/go.md) |
| 🩸 Blood | Its own web server, libsodium, libcurl | [`blood`](blood) | [Read](docs/blood.md) |

All four work with PostgreSQL and SQLite.

## Try it

You need [Bun](https://bun.sh), and no keys or accounts:

```sh
bun demo/start.ts       # or: bun demo/start.ts rust, go or blood
```

Open http://localhost:4420/sign-up. The providers and the mail are pretend. Beside each page you see the request, the answer, the cookie, and how deep into the cake it went.

## Use it

With a coding agent:

```sh
npx skills add Blankeos/authism
```

Then ask: "Add Authism to this app". Or [add it yourself](docs/add.md).

## What's in here

| Folder | What it's for |
|---|---|
| 📚 [`docs`](docs) | [Start here](docs/start.md), [the beliefs](docs/beliefs.md), [the spec](docs/spec/index.md), and [what your frontend sends](docs/frontend.md) |
| 🤖 [`skills/authism`](skills/authism/SKILL.md) | The same for a coding agent, so it can add Authism to your app |
| 🗄️ [`schema`](schema) | The tables, for PostgreSQL and SQLite |
| 🧪 [`suite`](suite) | The shared tests, which attack a running server over HTTP |
| 🖥️ [`demo`](demo) | Every page an app needs, with a live view of what happens |

## What has been checked

The JavaScript version passes every test in the suite, on SQLite and PostgreSQL. That means those checks pass, not that nothing can go wrong. This is an early version: a round of fixes to account linking and recovery is still on its way to the Rust, Go and Blood versions, which don't pass the newest tests yet. So don't put it in a live app yet. No person has audited it: [what was checked, and what wasn't](docs/not-covered.md).
