# For agents

- **Adding auth to someone's app?** Follow the next part, from top to bottom.
- **Changing Authism itself?** Skip to [the last part](#changing-authism-itself).

## Adding auth to an app

The person wants auth in their app, not a list of choices. Look at the app, then do all of it. There is nothing to install or read first.

**Get the files.** Clone this repo to a new folder outside the app, and work from the files, not from a summary of a web page. Paths below start there.

```sh
cd "$(mktemp -d)" && git clone --depth 1 https://github.com/Blankeos/authism && cd authism && pwd
```

**Look at the app:** its language and framework, its database, how it makes its tables, and how it makes its pages.

| You find | Do |
|---|---|
| No database | Use SQLite, `DATABASE_URL=file:app.db` |
| A framework or database library that isn't ours | Keep the app's. Step 3 says how |
| PostgreSQL or SQLite | Use the one it has, through the library it has |
| Another database | Say that Authism works with those two, and ask |
| A sign-in already | Ask before you replace it. Its users need a plan |
| A language that isn't in step 1 | Say so before you start: writing a [port](docs/porting.md) is a big job. Ask whether they want it. If nobody can answer, begin the port, and say plainly how far it got |

**Email and password, unless they asked for more.** The provider list is a set of recipes to pick from. [Which providers](#which-providers) says when to add one.

Never fill a gap with an auth library, or with a smaller auth of your own.

### The steps

<!-- from the docs: add -->
1. **Pick the version** in the app's language, and read its page: [JavaScript and TypeScript](docs/javascript.md), [Rust](docs/rust.md), [Go](docs/go.md) or [Blood](docs/blood.md). If there is none, [port it](docs/porting.md).
2. **Copy the auth folder**, whole: [`javascript/src/auth`](javascript/src/auth) or [`rust/src/auth`](rust/src/auth) to `src/auth`, [`go/auth`](go/auth) to `auth`, or [`blood/src`](blood/src) and [`blood/native`](blood/native). Install what it uses; the language page lists it. Its `providers.json` still holds every provider: the last step cuts it down.
3. **Use what the app already has:** its framework, its database library and its database. The libraries in our examples are only our picks. Don't add Hono or Kysely, say, to an app that uses something else: change just the lines that touch them, file by file, with the original beside you. Everything else stays as it is, such as the order of the checks, the transactions and the answers. The tests show whether it still follows the recipe. Where the app has nothing yet, take our picks.
4. **Make the tables** from [`schema`](schema), in the app's own database and with its own migrations. Don't rename anything. An app that makes its tables when it starts makes these only if `auth_user` isn't there. The app's columns go in its own tables, pointing at `auth_user.id`.
5. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along: without it, everyone shares one limit.
6. **Set the environment.** `DATABASE_URL` and `AUTH_CONFIRM_EMAIL=off` are enough for a first run: no mail server, no keys. Tell the app's owner it is off, and [what that costs](docs/spec/unconfirmed.md). Put them in a `.env` that the app reads by itself, so it starts with the same command as before; what is already set wins over the file, even when it is empty. On any port but 3000, set `PORT` or `AUTH_URL` there too. Keep `.env` and the database file out of git, and add a `.env.example`.
7. **Guard the app's own endpoints** with the same session check, and those that change things with the same cross-site check. Ask for a fresh sign-in before anything dangerous.
8. **Bring the pages** in [Your frontend](docs/frontend.md), with buttons only for the providers that `/auth/methods` names, made with whatever the app uses and in its look. [`demo/site/app.js`](demo/site/app.js) shows every call.
9. **Run the tests** [against the app](docs/testing.md), while `providers.json` is still whole: they sign in with every provider.
10. **Keep only the providers that were asked for.** Cut the app's `providers.json` down to [the chosen ones](docs/add.md#which-providers), their entries unchanged. None chosen: the file is `{}`. Build again if the app is built.
11. **Start it and sign up once**, the way a person would, at `localhost` and not `127.0.0.1`: changes from any address but `AUTH_URL` are refused. `/auth/methods` must name only chosen providers.
<!-- end -->

### Which providers

<!-- from the docs: which -->
Email and password are the default, with no provider. Add one only when:

- the person named it, or
- the app signs people in with it already, or
- the app's settings hold its OAuth client id and secret. An API key, such as one for Google Maps, is not that.

For the others, add nothing: no entry in `providers.json`, no button, no setting, no line in `.env` or `.env.example`. Don't stop to ask which ones. Finish, then say in one line that Google, GitHub and others can be added by asking.

For a chosen one without keys, put its two names in `.env` and `.env.example`, empty. It stays off, without a button, until both are filled in. `AUTH_URL` is needed from then on: leave its line beside them, commented out, and say so. Say where to get them, and which callback to register. If the app has the keys under other names, use the names from [the list](docs/provider-list.md#the-list). Never print them.
<!-- end -->

### Rows from before

<!-- from the docs: rows -->
An app that already has data gets a `user_id` that may be empty. Empty means nobody's yet: show it to no one. Hand old rows to an account by its email only once that email is confirmed. Otherwise whoever registers the address first gets them.
<!-- end -->

### Tell the person

Keep it short, in this order:

1. The one command that starts the app, and where to sign up.
2. What the tests said: how many passed, on which database, what failed, and what was not run. Say that they ran with the whole provider list, and what you checked after cutting it down. If one failed only sometimes, say that too. Never call it "secure".
3. That email confirmation is off, and what that costs. [How to turn it on](docs/start.md#turn-on-email-confirmation).
4. What works differently now: what needs a sign-in, and what happened to old rows.
5. Which providers you added, if any, and what they still need. Then one line: Google, GitHub and [others](docs/provider-list.md) can be added by asking.
6. That Authism is an early version, not ready for a live app: fixes to account linking and recovery are on their way.

### Never

- Never loosen or skip a test to get a pass. When code and spec disagree, the spec is right.
- Never rewrite the copied code from memory. Change only what touches a library the app doesn't use.
- Never add a provider nobody asked for, not even as a comment or an empty setting.
- Never log or print a token, password, code, cookie or mail body, and never commit a real key.

Optional: `npx skills add Blankeos/authism` gives your agent all of this as a skill, for next time.

## Changing Authism itself

The rules are in [`docs`](docs): [the beliefs](docs/beliefs.md), then [the spec](docs/spec/index.md). When code and spec disagree, the spec is right.

- The spec first, then the test, then the code. All in one change.
- Every test guards something real. Don't add one that repeats another, and don't loosen one to make code pass.
- Never log or print a token, password, code, cookie or mail body, and never commit a real key.
- Don't call it "secure". Say which checks it passes.
- Keep it small. Someone will read all of it before trusting it.
- Never edit `skills/authism/references` or `skills/authism/assets`, or the text between the markers in `SKILL.md` and in this file. They are built from the docs and the code.

```sh
bun scripts/skill.ts            # rebuild the skill after any change
bun scripts/skill.ts --check    # is it up to date, and do the docs' links work?
npx gittydocs@latest dev docs   # the docs site

cd javascript && bun install
bun run check                   # types
bun run test                    # the suite, SQLite
AUTHISM_DATABASE=postgres://… bun run test
bun breaks.ts                   # does the suite notice flaws?
```
