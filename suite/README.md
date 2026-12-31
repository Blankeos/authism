# The suite

One set of tests for every language. It starts your server with an empty database, plays the browser, Google, GitHub and the mail server, and looks into the database. It knows nothing about your code.

```sh
bun install
AUTHISM_CMD="./my-server" AUTHISM_DIR=../rust bun run.ts            # everything
AUTHISM_CMD="./my-server" AUTHISM_DIR=../rust bun run.ts reset      # files with "reset" in the name
```

| | |
|---|---|
| `AUTHISM_CMD` | Starts your server. It must read the settings in [SPEC.md](../SPEC.md#settings) and listen on `PORT`. Build it first: it has 20 seconds. |
| `AUTHISM_DIR` | Where to run that. Default: here. |
| `AUTHISM_DATABASE` | `sqlite` (default), or a PostgreSQL address where databases may be made and dropped, such as `postgres://postgres:pretend@127.0.0.1:5432/postgres`. |
| `AUTHISM_AT_ONCE` | How many files run side by side. Default 4. |
| `AUTHISM_LIST` | Set it to see every test, not only failures. |

**The server must not make the tables.** The suite does, from [`schema`](../schema).

**A server that is running already** works too, for a debugger. `bun run.ts env` prints the settings to start it with; add your own `DATABASE_URL` (with the tables made), `PORT` and `AUTH_URL`. Then run `AUTHISM_URL=http://localhost:3000 DATABASE_URL=… bun run.ts`. Tests that need other settings are skipped, and output isn't searched for secrets.

## What it can't see

Whether secrets come from a secure random source, whether comparisons in memory take constant time, how many passwords are hashed at once, and anything about hosting. [SPEC.md](../SPEC.md) marks those with ◦: review them by hand.

## Does it notice?

`bun breaks.ts` in [`javascript`](../javascript) breaks the code about a hundred ways, one at a time, and checks that a test fails each time. When you add a rule, add the test and the break.
