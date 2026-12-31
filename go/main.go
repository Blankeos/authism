// A small app around the auth: its pages, one endpoint of its own, and /auth.
//
//	go run .         starts it
//	go run . setup   makes the tables in DATABASE_URL that are not there yet
package main

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"

	"authism/auth"
)

// site holds the demo's pages. Yours take their place.
const site = "../demo/site"

func main() {
	log.SetFlags(0)
	run := serve
	if len(os.Args) > 1 && os.Args[1] == "setup" {
		run = setup
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func serve() error {
	settings, err := auth.ReadSettings(os.Getenv)
	if err != nil {
		return err
	}
	db, err := open(settings.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	pages, err := os.ReadDir(site)
	if err != nil {
		return err
	}
	a, err := auth.New(settings, db)
	if err != nil {
		return fmt.Errorf("%w\nIs DATABASE_URL right, and are the tables there? Make them with: go run . setup", err)
	}
	defer a.Close()

	mux := http.NewServeMux()
	mux.Handle("/auth", a.Handler())
	mux.Handle("/auth/", a.Handler())
	// Your own endpoints use the same two checks.
	mux.Handle("/api/hello", a.SameSiteOnly(a.RequireUser(http.HandlerFunc(hello))))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		// Whatever isn't a file is a page's address, and app.js knows which.
		name := "index.html"
		for _, page := range pages {
			if r.URL.Path == "/"+page.Name() {
				name = page.Name()
			}
		}
		file, err := os.Open(filepath.Join(site, name))
		if err != nil {
			http.Error(w, "Something went wrong.", http.StatusInternalServerError)
			return
		}
		defer file.Close()
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Content-Type-Options", "nosniff")
		http.ServeContent(w, r, name, time.Time{}, file)
	})

	server := &http.Server{
		Addr:    net.JoinHostPort(or(os.Getenv("HOST"), "127.0.0.1"), or(os.Getenv("PORT"), "3000")),
		Handler: mux,
		// Slow senders must not hold connections open. Coming back from Google takes up to 25 seconds.
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ended := make(chan error, 1)
	go func() { ended <- server.ListenAndServe() }()
	log.Printf("Listening on http://%s", server.Addr)
	select {
	case err := <-ended:
		return err
	case <-ctx.Done():
	}
	stop() // a second Ctrl-C ends it at once
	wait, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(wait); err != nil {
		server.Close() // the slow ones are cut off
		return err
	}
	return nil
}

func hello(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.MarshalWrite(w, map[string]*string{"hello": auth.UserFrom(r.Context()).Email})
}

// open connects to PostgreSQL, or to SQLite with what the auth needs from it: foreign keys, and
// transactions that lock when they start instead of failing halfway.
func open(address string) (*sql.DB, error) {
	if !strings.HasPrefix(address, "file:") {
		db, err := sql.Open("pgx", address)
		if err != nil {
			return nil, errors.New("DATABASE_URL can't be read as a PostgreSQL address") // err may quote it
		}
		db.SetMaxOpenConns(20)
		db.SetMaxIdleConns(20)
		db.SetConnMaxIdleTime(5 * time.Minute)
		return db, nil
	}
	join := "?"
	if strings.Contains(address, "?") {
		join = "&"
	}
	db, err := sql.Open("sqlite", address+join+"_txlock=immediate&_busy_timeout=5000&_foreign_keys=on&_journal_mode=WAL&_synchronous=NORMAL")
	if err == nil {
		db.SetMaxOpenConns(8)
		db.SetMaxIdleConns(8)
	}
	return db, err
}

func setup() error {
	settings, err := auth.ReadSettings(os.Getenv)
	if err != nil {
		return err
	}
	db, err := open(settings.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := db.Ping(); err != nil {
		return err
	}
	kind := "postgres"
	if strings.HasPrefix(settings.DatabaseURL, "file:") {
		kind = "sqlite"
	}
	if err := makeLevel(db, kind, "1-sign-in", "auth_account"); err != nil {
		return err
	}
	if settings.Organizations() {
		return makeLevel(db, kind, "2-organizations", "auth_organization")
	}
	return nil
}

// makeLevel runs one file of the schema, unless its tables are there.
func makeLevel(db *sql.DB, kind, level, table string) error {
	if rows, err := db.Query("SELECT 1 FROM " + table + " WHERE 1 = 0"); err == nil {
		rows.Close()
		fmt.Println(level + ": already there.")
		return nil
	}
	schema, err := os.ReadFile(filepath.Join("../schema", kind, level+".sql"))
	if err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(string(schema)); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	fmt.Println(level + ": ready.")
	return nil
}

func or(value, otherwise string) string {
	if value == "" {
		return otherwise
	}
	return value
}
