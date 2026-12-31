# 🍰 Authism

**An auth recipe for any language, with a test that checks you followed it.**

Not a package you install, and not a service: the code ends up in your app, and it's yours.

To add it, open your app in a coding agent and say:

```text
Add auth to this app using https://github.com/Blankeos/authism
```

The agent adds the code, the tables and the pages to your project, then runs the test. Look it over like any other change. [What happens next](https://authism.pages.dev/start).

> 🤖 **Are you that agent?** Clone this repo outside the app, `git clone --depth 1 https://github.com/Blankeos/authism`, and follow [`AGENTS.md`](AGENTS.md) in it.

## What's in it

- 📖 **The recipe.** [The rules](docs/spec/index.md) for doing auth well, the same in every language.
- 🍰 **Ready-made versions.** JavaScript, Rust, Go and Blood. Copy one and own it.
- 🧪 **The test.** [One command](docs/testing.md) that checks your app against the recipe.

Your app gets sign-up, sign-in, password reset, an account page, and [34 providers](docs/provider-list.md) such as Google, GitHub and Apple once you add their keys.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/%5Bimages%5D/cake-dark.svg">
  <img src="docs/%5Bimages%5D/cake-light.svg" width="560" alt="A layer cake cut in half. Layers from the top: Page, Routes, Ways in, Sessions, Database. Jam labelled Auth runs through all of them. A key goes down, a cookie comes back up.">
</picture>

Sponge is your stack. Jam is auth.

## Ready-made versions

| Language | Built with | Code | Guide |
|---|---|---|---|
| 🟨 JavaScript | TypeScript on Bun or Node, Hono, Kysely | [`javascript`](javascript) | [Read](docs/javascript.md) |
| 🦀 Rust | axum, sqlx | [`rust`](rust) | [Read](docs/rust.md) |
| 🐹 Go | The standard library, pgx | [`go`](go) | [Read](docs/go.md) |
| 🩸 Blood | Its own web server, libsodium, libcurl | [`blood`](blood) | [Read](docs/blood.md) |

All four work with PostgreSQL and SQLite, follow the same rules, and pass the same tests.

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

The JavaScript, Rust, Go and Blood versions pass every test in the suite, on SQLite and PostgreSQL. That means those checks pass, not that nothing can go wrong. This is an early version: a round of fixes to account linking and recovery is still on its way, so don't put it in a live app yet. No person has audited it: [what was checked, and what wasn't](docs/not-covered.md).
