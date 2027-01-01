# The suite

One set of tests for every language, and the `authism` command that runs it. [Test your app](../docs/testing.md) says how to use it. This page says how it is made.

## The design

**One command, no AI, the same checks every time.** `authism test` starts the app with an empty database, plays the browser, the mail server and the providers, attacks it over HTTP, and says what happened.

**No config for Authism as it is.** `authism.json` lists only what differs. A moved parent takes one line, and a route takes everything under it along. A wrong key stops the run and names the nearest right one.

**One engine.** Every request goes through `Browser.send` in `lib/harness.ts`. That is where routes and fields get their other names, so no test knows about them.

| | Runs on | Needs |
|---|---|---|
| `tests/everywhere.test.ts` | any sign-in, ours or not | HTTP, and pretend mail and providers where the app has those. It judges what an attacker gets out of it, never the wording of an answer |
| the other files | Authism | exact answers, and a look into the tables |

An app that isn't Authism says `"authism": false`. Then only the first row runs, and the result says so.

**What a test can't do, it says.** It throws `NotChecked` with a reason: a provider the app doesn't have, a table that isn't there, a limit that came too early. That is never counted as a pass.

**Nothing real is touched, and that is proven first.** Only this machine, unless a long option says otherwise. The app gets a database of its own. Before anything else, the command makes sure that the app really uses it: for Authism with a session planted in it, for others with one account, whose address must turn up in it. Then the first link or code it asks for must reach the pretend mail server before it asks for another. If either can't be shown, it stops. [What can still happen](../docs/testing.md#what-it-does-to-your-app).

**Pretend mail and providers.** Authism takes both from its settings. Others get the same settings, and give them their own names in `start`. In JavaScript, `lib/reroute.mjs` also catches calls to the well-known providers and mail services, so the app's code stays as it is.

**An honest app may be odd.** `bun holes.ts` runs the checks on [a small app](sample) with one hole at a time, and with habits that once confused a test: a mail after signing up, or a limit on all requests together.

**An app may be set up wrong.** `bun untouched.ts` runs the command on copies of that app whose database or mail service is the real one: set in `.env`, in the start command, or fixed in the code. It counts what ends up there.

**The version is written once,** in [`releases.json`](../releases.json), newest first. The command reads its own copy, compares it with the `version` in `authism.json`, and asks GitHub whether there is a newer one.

## Working on Authism itself

```sh
AUTHISM_CMD="./my-server" AUTHISM_DIR=../rust bun run.ts [part of a file name …]
```

| Variable | |
|---|---|
| `AUTHISM_CMD`, `AUTHISM_DIR` | How to start the server, and where |
| `AUTHISM_DATABASE` | `sqlite` (default), or a PostgreSQL address where databases may be made and dropped |
| `AUTHISM_ORGANIZATIONS` | `on` for a server with level 2 |
| `AUTHISM_PROVIDERS` | Which providers it has: ids with commas between them, or its `providers.json`. Default: all |
| `AUTHISM_AT_ONCE` | How many files run side by side. Default 4 |
| `AUTHISM_LIST` | Set it to see every test |

`bun breaks.ts` in [`javascript`](../javascript), [`rust`](../rust) or [`blood`](../blood), and `go run ./breaks` in [`go`](../go), break the code on purpose, one flaw at a time, and check that a test notices each.
