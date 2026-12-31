# Authism in Go

Go 1.27 or later. No auth library: the standard library, the database drivers (`pgx`, `modernc.org/sqlite`, both without cgo) and Argon2id from `golang.org/x/crypto`.

To put it in your app, follow [references/go.md](../references/go.md). This folder is a small app around it.

## Try it

```sh
export DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off
go run . setup      # makes the tables, once
go run .            # http://localhost:3000
```

`AUTH_CONFIRM_EMAIL=terminal` prints the mails instead of sending them, so you can try every page. The rest is in [the settings](../references/settings.md). `bun demo/start.ts go`, from the folder above, adds pretend providers and mail.

## Check it

[One command](../references/testing.md) attacks it, as it would your own app:

```sh
go build -o server .
npx github:Blankeos/authism test --start "./server"
```

The whole suite, for working on Authism itself:

```sh
go build -o server .
cd ../suite && bun install
AUTHISM_ORGANIZATIONS=on AUTHISM_CMD=../go/server AUTHISM_DIR=../go bun run.ts
```

Set `AUTHISM_DATABASE` to run it on PostgreSQL. `go run ./breaks` makes about 320 mistakes on purpose, one at a time, and checks that the suite notices each: do that after you change the code. `go run ./chosen` tests an app that keeps only some of the providers, or none.

To look for data races, build with `-race` and start it as `AUTHISM_CMD="env GORACE='log_path=/tmp/race' ../go/server"`: the reports land in `/tmp/race.*`. Hashing is about ten times slower in that build, so on a busy machine some tests may time out.
