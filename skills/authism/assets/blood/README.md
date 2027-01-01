# Authism in Blood

[Blood](https://github.com/anomalyco/blood) 0.0.26, on SQLite or PostgreSQL. No auth library: Argon2id, SHA-256 and signing come from libsodium and OpenSSL, HTTPS and mail go through libcurl.

To put it in your app, follow [references/blood.md](../references/blood.md). This folder is a small app around it.

## Try it

```sh
brew install libsodium openssl      # macOS has libcurl
sqlite3 app.db < ../schema/sqlite/1-sign-in.sql
blood build authism.main -o authism
DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off ./authism
```

Open http://localhost:3000/sign-up. The pages come from [`demo/site`](../demo/site). For PostgreSQL, load `../schema/postgres/1-sign-in.sql` and set `DATABASE_URL=postgres://…`. The rest is in [the settings](../references/settings.md). `bun demo/start.ts blood`, from the folder above, adds pretend providers and mail.

## Check it

```sh
node ../suite/authism.js test --start ./authism
```

That is [the command for your own app](../references/testing.md). Everything at once, with every provider and organizations:

```sh
cd ../suite
AUTHISM_CMD=../blood/authism AUTHISM_DIR=../blood AUTHISM_ORGANIZATIONS=on bun run.ts
```

Set `AUTHISM_DATABASE` to run it on PostgreSQL. `bun breaks.ts` makes mistakes on purpose, one at a time, and checks that the suite notices each: do that after you change the code.
