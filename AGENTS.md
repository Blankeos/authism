# For agents

Authism is code to copy, not a package to install. Read [BELIEFS.md](BELIEFS.md) and [SPEC.md](SPEC.md) first. When code and spec disagree, the spec is right.

## Add it to an app

1. **Pick the version** in the app's language. If there is none, port it (below).
2. **Copy** `javascript/src/auth` into the app, and `data/common-passwords.txt` next to it. Fix the path to that list at the top of `words.ts`.
3. **Make the tables** from [`schema`](schema) with the app's own migrations. Don't rename anything. The app's columns go in its own tables, pointing at `auth_user.id`.
4. **Mount it** at `/auth`, on the same origin as the pages. Pass the connection's address along, as `javascript/src/server.ts` does: without it, everyone shares one limit.
5. **Set the environment** as in [SPEC.md](SPEC.md#settings). No mail server yet? The server refuses to start until you choose `AUTH_CONFIRM_EMAIL=off`. Tell the person [what that costs](SPEC.md#unconfirmed-emails) and let them choose; never set it quietly. Behind a proxy, set `AUTH_TRUSTED_PROXIES` to how many there are. Too low and everyone shares one limit; too high and anyone can pretend to be anyone.
6. **Guard the app's own endpoints** with `sameSiteOnly` and `needUser`. Use `needFreshUser` for the dangerous ones.
7. **Bring the pages** in [Your frontend](SPEC.md#your-frontend), made with whatever the app uses. [`example/index.html`](example/index.html) shows every call.
8. **Run the suite** against the app. Tell the person what passed, what failed, and what you did not run.

Register the callbacks with Google and GitHub: `AUTH_URL/auth/google/callback`, `AUTH_URL/auth/github/callback`.

## Port it to another language

1. Work from SPEC.md, `schema` and `data`. You shouldn't need to read another version. If you do, the spec has a gap: fix the spec.
2. No auth libraries. Fine to use: a web framework, a database driver, an Argon2 library, an SMTP client, the language's crypto.
3. Get the suite running early ([how](suite/README.md)), then go file by file: `requests`, `sign-up`, `sign-in`, `sessions`, `reset`, `account`, `providers`, `limits`, `settings`, `token`, `unconfirmed`.
4. Run it on every database you support. PostgreSQL finds races and deadlocks that SQLite can't.
5. Read the lines marked ◦ in the spec and check them by hand.
6. Break your code on purpose, as [`javascript/breaks.ts`](javascript/breaks.ts) does, and see that the suite notices.

## Change it

- The spec first, then the test, then the code. All in one change.
- Every test guards something real. Don't add one that repeats another, and don't loosen one to make code pass.
- Never log or print a token, password, code, cookie or mail body, and never commit a real key.
- Don't call it "secure". Say which checks it passes.
- Keep it small. Someone will read all of it before trusting it.

```sh
cd javascript
bun run check                 # types
bun run test                  # the suite, SQLite
AUTHISM_DATABASE=postgres://… bun run test
bun breaks.ts                 # does the suite notice flaws?
```
