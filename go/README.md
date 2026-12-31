# Authism in Go

Go 1.27 or later. No auth library: the standard library, the database drivers (`pgx`, `modernc.org/sqlite`, both without cgo) and Argon2id from `golang.org/x/crypto`.

## Try it

```sh
export DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off
go run . setup      # makes the tables, once
go run .            # http://localhost:3000
```

`AUTH_CONFIRM_EMAIL=terminal` prints the mails instead of sending them, so you can try every page. The other settings are in [SPEC.md](../SPEC.md#settings).

## Take it into your app

1. Copy `auth/` into your module, and change `authism/auth/emails` in its imports to your path.
2. Copy [`data/common-passwords.txt`](../data/common-passwords.txt) next to your `main.go`.
3. Make the tables from [`schema/`](../schema) with your own migrations.
4. Open the database the way `open` in [`main.go`](main.go) does. On SQLite the auth relies on all of its options.
5. Mount it:

```go
//go:embed common-passwords.txt
var commonPasswords []byte

settings, err := auth.ReadSettings(os.Getenv)
a, err := auth.New(settings, db, commonPasswords)
defer a.Close() // after the server has stopped: it sends the mails that are waiting

mux.Handle("/auth/", a.Handler())
mux.Handle("POST /api/notes", a.SameSiteOnly(a.RequireUser(addNote)))
mux.Handle("DELETE /api/team", a.SameSiteOnly(a.RequireFreshUser(deleteTeam)))

func addNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFrom(r.Context()) // never nil behind RequireUser
}
```

Keep the timeouts of `http.Server` in `main.go`: Go has none by default. The write timeout must stay above 10 seconds, which is how long Google or GitHub may take.

Each password being hashed takes 19 MiB, one per processor at a time, and Go frees them late. On a small server set `GOMEMLIMIT`, for example to `300MiB`: with 12 processors and 95 sign-ins at once that brought the peak from 623 down to 356 MiB, and was no slower.

The mails are in `auth/emails`, one file each. The pages are yours: see [Your frontend](../SPEC.md#your-frontend).

## Check it

```sh
go build -o server .
cd ../suite && bun install
AUTHISM_CMD=../go/server AUTHISM_DIR=../go bun run.ts
```

Set `AUTHISM_DATABASE` to run it on PostgreSQL. `go run ./breaks` makes about 125 mistakes on purpose, one at a time, and checks that the suite notices each: do that after you change the code. To look for data races, build with `-race` and start it as `AUTHISM_CMD="env GORACE='log_path=/tmp/race' ../go/server"`: the reports land in `/tmp/race.*`. Hashing is about ten times slower in that build, so on a busy machine some tests may time out.
