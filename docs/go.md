---
title: Go
description: The standard library with pgx or a pure Go SQLite, for PostgreSQL and SQLite.
---

**You can build this with the router and the database library you like, or none at all. We just chose Go's own `net/http` and `database/sql`, with pgx for PostgreSQL and modernc for SQLite.** The spec is what matters. `a.Handler()` is a plain `http.Handler`, so most routers take it as it is. For another database library, change only the queries, and [run the tests](/testing).

Go 1.27 or later, with `net/http` and `database/sql`. Works with PostgreSQL and SQLite, without cgo. No web framework, and no auth library.

## Install

Copy [`go/auth`](https://github.com/Blankeos/authism/tree/main/go/auth) into your module as `auth`, and change `authism/auth/emails` in its imports to your module's path. Then:

```sh
go get golang.org/x/crypto
go get github.com/jackc/pgx/v5      # for PostgreSQL
go get modernc.org/sqlite           # for SQLite
```

`auth` never imports a driver: your own `main.go` does.

## Make the tables

Add `1-sign-in.sql` from [`schema`](https://github.com/Blankeos/authism/tree/main/schema), for your database, to the app's migrations, and `2-organizations.sql` when you want [organizations](/spec/organizations). If the app has no migrations, copy `setup` from [`main.go`](https://github.com/Blankeos/authism/blob/main/go/main.go): it makes what isn't there yet, and the second file only with `AUTH_ORGANIZATIONS=on`.

These two settings are enough to start, and [what you lose with `off`](/spec/unconfirmed) is worth knowing:

```sh
export DATABASE_URL=file:app.db AUTH_CONFIRM_EMAIL=off
```

The code reads only the environment. To keep the settings in a `.env`, load it first thing in `main`: a few lines of your own, or `godotenv.Load()` from [godotenv](https://github.com/joho/godotenv).

## Mount it

Copy `open` from [`main.go`](https://github.com/Blankeos/authism/blob/main/go/main.go), and open the database with it. On SQLite the auth relies on every option in there.

```go title="main.go"
settings, err := auth.ReadSettings(os.Getenv)
if err != nil {
	log.Fatal(err)
}
db, err := open(settings.DatabaseURL)
if err != nil {
	log.Fatal(err)
}
a, err := auth.New(settings, db)
if err != nil {
	log.Fatal(err)
}
defer a.Close() // after the server has stopped: it sends the mails that are waiting

mux := http.NewServeMux()
mux.Handle("/auth", a.Handler()) // who is signed in: Go's router wants it apart from the rest
mux.Handle("/auth/", a.Handler())
// Your own endpoints use the same two checks.
mux.Handle("POST /api/notes", a.SameSiteOnly(a.RequireUser(http.HandlerFunc(addNote))))
```

Take the timeouts of `http.Server` from `main.go` too: Go has none by default. Keep the write timeout above 25 seconds, which is how long coming back from a provider may take. And take what it does when it is told to stop: finish the requests, then `Close`. Without it, the mails that are waiting are lost.

The limits read the connection's address from `r.RemoteAddr`. Middleware that changes it must not run before the auth: set [`AUTH_TRUSTED_PROXIES`](/spec/settings) instead.

## Test it

Build the app, then [attack its sign-in](/testing) with one command. It needs [Node](https://nodejs.org), or Bun, but only to run the test:

```sh
go build -o server .
npx github:Blankeos/authism test --start "./server"
```

It makes the tables itself, in a new SQLite database. If your `main.go` imports only the PostgreSQL driver, add `--database` with [a server where databases may be made](/testing#the-config).

To check your providers, organizations and phone app too, write an `authism.json` beside `go.mod`, with only what your app has. `authism init` can't write it here, because `auth.New` stops an app without tables.

```json title="authism.json"
{
  "version": "0.1.0",
  "start": "./server",
  "providers": ["google", "github"],
  "organizations": true,
  "app_url": "https://phone.example.com/signed-in"
}
```

Then `npx github:Blankeos/authism test` is enough. Build again after every change: the test runs the program, not the code.

## Your own tables

Point them at `auth_user.id`, a text column, and use the same `*sql.DB`:

```go title="notes.go"
// CREATE TABLE note (
//   id      TEXT PRIMARY KEY,
//   user_id TEXT NOT NULL REFERENCES auth_user (id) ON DELETE CASCADE,
//   text    TEXT NOT NULL
// )
func addNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFrom(r.Context()) // never nil behind RequireUser
	// ... INSERT INTO note, with user.ID
}
```

Take the user's id from `UserFrom`, never from the request. `user.Email` is `nil` for someone whose provider told no proven address, and it is proven when `user.EmailConfirmed` is true.

Put `SameSiteOnly` on your own endpoints that only read, too: it also turns away a page that passes for a [phone app](/spec/apps). It doesn't look at the body. Check what your own endpoints get.

What belongs to an [organization](/spec/organizations) goes behind `RequireMember`, with the organization's id in the path, always under the name `organization`:

```go title="main.go"
mux.Handle("POST /api/organizations/{organization}/notes",
	a.SameSiteOnly(a.RequireMember(auth.Admin, http.HandlerFunc(addTeamNote))))
```

`OrganizationFrom` then gives its id and name, and the role this person has in it: `auth.Member`, `auth.Admin` or `auth.Owner`, each of which may do what the ones before it may. A role that doesn't exist, such as `"Owner"`, stops the app when it starts.

## What it gives you

| From `auth` | |
|---|---|
| `ReadSettings(os.Getenv)` | The [settings](/spec/settings), or an error that names the wrong one |
| `New(settings, db)` | The auth. `Close` it last |
| `a.Handler()` | Every route under `/auth` |
| `a.RequireUser(next)` | Lets signed-in people through, or answers `401 signed_out` |
| `a.RequireFreshUser(next)` | The same, only if they signed in within the last 10 minutes |
| `a.RequireMember(auth.Admin, next)` | The same as `RequireUser`, only with that role or a higher one in the organization in the path. Answers `404 not_found` to whoever isn't in it, and `403 not_allowed` below that role |
| `a.SameSiteOnly(next)` | Refuses changes that another site asks for |
| `UserFrom(ctx)` | Who that is |
| `OrganizationFrom(ctx)` | The organization, behind `RequireMember` |

## Where things are

| File | |
|---|---|
| `routes_*.go` | The endpoints |
| `sessions.go` `links.go` `codes.go` `limits.go` | Sessions and cookies, mailed links and codes, counting |
| `accounts.go` | What signs a user in: their password and providers |
| `apps.go` | The codes that bring someone back into a phone app |
| `organizations.go` | Members, roles, invitations |
| `providers.go` `oauth.go` `told.go` `discovery.go` | Reading `providers.json`, following it, finding things in the answers, and asking an issuer for its addresses |
| `words.go` `password.go` | What a good email and password are, and hashing |
| `http.go` `settings.go` `db.go` | Checks on every request, the environment, the tables |
| `emails/` | One file per mail. Change the words here |

## Memory

Each password being hashed takes 19 MiB, one per processor at a time, and Go gives it back late. On a small server set `GOMEMLIMIT`. With 12 processors and 95 sign-ins at once, `GOMEMLIMIT=300MiB` brought the peak from about 700 down to 390 MiB, and was about as fast.
