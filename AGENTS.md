# For agents

- **Adding auth to someone's app?** Follow the next part, from top to bottom.
- **Adding a provider to an app that has Authism already?** Do only [that part](#adding-a-provider-later).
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

**Email and password, and Google, unless they said otherwise.** [Which providers](#which-providers) has the rule. Don't ask about it before you start.

Never fill a gap with an auth library, or with a smaller auth of your own.

### The steps

<!-- from the docs: add -->
1. **Pick the example** in the app's language, and read its page: [JavaScript and TypeScript](docs/javascript.md), [Rust](docs/rust.md), [Go](docs/go.md) or [Blood](docs/blood.md). If there is none, [port it](docs/porting.md).
2. **Copy the auth folder**, whole: [`javascript/src/auth`](javascript/src/auth) or [`rust/src/auth`](rust/src/auth) to `src/auth`, [`go/auth`](go/auth) to `auth`, or [`blood/src`](blood/src) and [`blood/native`](blood/native). Install what it uses; the language page lists it. Its `providers.json` still holds every provider: step 9 cuts it down.
3. **Use what the app already has:** its framework, its database library and its database. The libraries in our examples are only our picks. Don't add Hono or Kysely, say, to an app that uses something else: change just the lines that touch them, file by file, with the original beside you. Everything else stays as it is, such as the order of the checks, the transactions and the answers. The tests show whether it still follows the spec. Where the app has nothing yet, take our picks.
4. **Make the tables** from [`schema`](schema): `1-sign-in.sql` for its database, in the app's own database and with its own migrations. Don't rename anything. An app that makes its tables when it starts makes these only if `auth_user` isn't there. The app's columns go in its own tables, pointing at `auth_user.id`.
5. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along: without it, everyone shares one limit.
6. **Set the environment.** `DATABASE_URL` and `AUTH_CONFIRM_EMAIL=off` are enough for a first run: no mail server, no keys. Tell the app's owner it is off, and [what that costs](docs/spec/unconfirmed.md). Put them in a `.env` that the app reads by itself, so it starts with the same command as before; what is already set wins over the file, even when it is empty. On any port but 3000, set `PORT` or `AUTH_URL` there too. Keep `.env` and the database file out of git, and add a `.env.example`.
7. **Guard the app's own endpoints** with the same session check, and those that change things with the same cross-site check. Ask for a fresh sign-in before anything dangerous.
8. **Bring the pages** in [Your frontend](docs/frontend.md), with buttons only for the providers that `/auth/methods` names, made with whatever the app uses and in its look. [`demo/site/app.js`](demo/site/app.js) shows every call.
9. **Keep only the chosen providers.** Cut the app's `providers.json` down to [the chosen ones](docs/add.md#which-providers), their entries unchanged. With none, the file is `{}`.
10. **Start it and sign up once**, the way a person would, at `localhost` and not `127.0.0.1`: changes from any address but `AUTH_URL` are refused. `/auth/methods` must name only chosen providers, and only those with keys.
11. **Test it, as the last step.** Build the app if it is built. In its folder, run `npx github:Blankeos/authism init` once, which writes down the recipe's version and the providers, then `npx github:Blankeos/authism test`. [How to read the result](docs/testing.md#read-the-result). Fix what fails, build again, and run it again, until nothing does. Keep `authism.json` in git. In Rust, Go or Blood both need `--start "<command>"`, unless `authism.json` has it. When `init` can't start the app because its tables aren't there, [write the file by hand](docs/testing.md#if-your-app-is-different).
<!-- end -->

### Which providers

<!-- from the docs: which -->
This is for the first setup, when the app gets its auth.

| They said | Build |
|---|---|
| Nothing about providers | Email and password, and Google. Also any provider the app signs people in with already, or whose OAuth client id and secret are in its settings |
| Some providers by name | Email and password, and exactly those |
| "Just email" | Email and password alone |

Don't ask which ones before you start. An API key, such as one for Google Maps, is not an OAuth key.

Add nothing for the others: no entry in `providers.json`, no button, no setting, no line in `.env` or `.env.example`.

One without keys stays off, and shows no button. [Turn one on](docs/provider-list.md#turn-one-on) says how to leave it ready. If the app has its keys under other names, use the names from [the list](docs/provider-list.md#the-list). Never print them.

When everything is done, end with one short offer that names a few they don't have, such as "Want any other providers, like GitHub or Apple? Just ask." Don't wait for the answer. Make this offer once, at the end of this first setup, and never in later work.
<!-- end -->

### Codes, phone apps and organizations

<!-- from the docs: codes -->
All three are off, and most apps don't need them. When the person asks for one:

- **Signing in with a mailed code:** set `AUTH_CODE_KEY` to what `openssl rand -base64 32` prints. It needs mail. [How it works](docs/spec/codes.md).
- **Phone apps:** set `AUTH_APP_URLS` to the address of your app, such as `https://phone.example.com/signed-in`. [How it works](docs/spec/apps.md).
- **Organizations:** run `2-organizations.sql`, then set `AUTH_ORGANIZATIONS=on`. It only adds tables. [Who may do what](docs/spec/organizations.md).
<!-- end -->

### Rows from before

<!-- from the docs: rows -->
An app that already has data gets a `user_id` that may be empty. Empty means nobody's yet: show it to no one. Hand old rows to an account by its email only once that email is confirmed. Otherwise whoever registers the address first gets them.
<!-- end -->

### Tell the person

Keep it short, in this order:

1. The one command that starts the app, and where to sign up.
2. What the test said: how many passed, on which database, what failed, and what was not checked. If one failed only sometimes, say that too. Never call it "secure". Name the command, so they can run it themselves.
3. That email confirmation is off, and what that costs. [How to turn it on](docs/start.md#turn-on-email-confirmation).
4. What works differently now: what needs a sign-in, and what happened to old rows.
5. Which providers you added, if any, and for each: which keys turn it on, where to get them, and the callback to register.
6. That Authism is an early version, not ready for a live app: fixes to account linking and recovery are on their way.
7. Last, the one-line offer of other providers from [Which providers](#which-providers). Only now, at the first setup.

### Never

- Never loosen or skip a test to get a pass. When code and spec disagree, the spec is right.
- Never rewrite the copied code from memory. Change only what touches a library the app doesn't use.
- Never add a provider that wasn't chosen, not even as a comment or an empty setting.
- Never log or print a token, password, code, cookie or mail body, and never commit a real key.

Optional: `npx skills add Blankeos/authism` gives your agent all of this as a skill, for next time.

## Adding a provider later

The app has Authism, and the person wants one more way in. Clone this repo as above, and change nothing else.

<!-- from the docs: providers -->
1. **Paste its entry**, unchanged, from [`data/providers.json`](data/providers.json) into the `providers.json` in the app's auth folder. Leave the others there alone. Settings for a provider that isn't in there do nothing.
2. **Add its button** to the sign-in, sign-up and account pages. Pages that draw a button for each one that `/auth/methods` names have it already.
3. **Name its keys**, `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`, in `.env` and `.env.example`, empty until the person has them, and wherever the app's README lists them. A few providers need more: [the list](docs/provider-list.md#the-list) says which. `AUTH_URL` is needed once they are filled in: until then its line can stay commented out.
4. **Say which callback to register** at the provider: `AUTH_URL/auth/sign-in/<id>/callback`, such as `https://app.example.com/auth/sign-in/google/callback`.
5. **Test it.** Add its id to `providers` in the app's `authism.json`, and run `npx github:Blankeos/authism test` in the app's folder. [More on that](docs/testing.md). Then start the app: `/auth/methods` names the provider once its keys are set, and not before.
6. **Sign in with it once.** The entries were checked against the providers' docs, not with real keys.

```sh title=".env"
AUTH_URL=https://app.example.com
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
```

Someone whose account has the same email comes into that account, when the provider [proves the address](docs/provider-list.md#the-list). Several don't: their people start without an email. `AUTH_LINK_BY_EMAIL=off` turns that off: then they sign in first and link it themselves.
<!-- end -->

Then tell them, in a few lines: which keys to set, where to get them, which callback to register, and what the tests said.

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
