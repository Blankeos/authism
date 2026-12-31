# 🍰 Authism

**A well-tested auth spec for your agents.**

Authism is a spec your coding agent follows to build auth right into your app: sign-up, sign-in, password reset, Google and more. When it's done, a deterministic test checks that it's good to go.

**The best part?** It works in any language, and you completely own your auth: the code, the database and the users. No auth service, no auth package.

To add it, open your app in a coding agent and say:

```text
Add auth to this app using https://github.com/Blankeos/authism
```

> 🤖 **Are you that agent?** Clone this repo outside the app, `git clone --depth 1 https://github.com/Blankeos/authism`, and follow [`AGENTS.md`](AGENTS.md) in it.

## What's in it

| Part | What it is |
|---|---|
| 📖 **Spec**<br />(recipe) | [The rules](docs/spec/index.md) for doing auth well, the same in every language |
| 🍰 **Examples**<br />(cakes) | [JavaScript](docs/javascript.md), [Rust](docs/rust.md), [Go](docs/go.md) and [Blood](docs/blood.md), ready-made. Copy one and own it |
| 😋 **Test**<br />(taster) | [Checks your app](docs/testing.md) against the recipe, whatever it's written in |

Use the framework and database library you like. Google sign-in is the default, and there are [33 more providers](docs/provider-list.md) to pick from.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/%5Bimages%5D/cake-dark.svg">
  <img src="docs/%5Bimages%5D/cake-light.svg" width="560" alt="A layer cake cut in half. Layers from the top: Page, Routes, Ways in, Sessions, Database. Jam labelled Auth runs through all of them. A key goes down, a cookie comes back up.">
</picture>

Sponge is your stack. Jam is auth.

## The examples

| Language | Built with | Code | Guide |
|---|---|---|---|
| 🟨 JavaScript | TypeScript on Bun or Node, Hono, Kysely | [`javascript`](javascript) | [Read](docs/javascript.md) |
| 🦀 Rust | axum, sqlx | [`rust`](rust) | [Read](docs/rust.md) |
| 🐹 Go | The standard library, pgx | [`go`](go) | [Read](docs/go.md) |
| 🩸 Blood | Its own web server, libsodium, libcurl | [`blood`](blood) | [Read](docs/blood.md) |

"Built with" is our choice, not a requirement. All four work with PostgreSQL and SQLite, follow the same rules, and pass the same tests.

## For the curious

*Authism, noun.* The belief that you should own your auth.

| | |
|---|---|
| 📚 [The docs](https://authism.pages.dev) | [The beliefs](docs/beliefs.md), and [the spec](docs/spec/index.md) with every detail |
| 🖥️ [The demo](demo) | `bun demo/start.ts` shows every page, and what happens behind it |
| 🧪 [The tests](suite) | They attack a running server over HTTP, in any language |
| ✋ [By hand](docs/add.md) | The same steps, without an agent |
| 🧩 [The skill](skills/authism/SKILL.md) | Optional: `npx skills add Blankeos/authism` |

## What has been checked

The JavaScript version passes every test in the suite, on SQLite and PostgreSQL. That means those checks pass, not that nothing can go wrong. This is an early version: a round of fixes to account linking and recovery is still on its way to the Rust, Go and Blood versions, which don't pass the newest tests yet. So don't put it in a live app yet. No person has audited it: [what was checked, and what wasn't](docs/not-covered.md).
