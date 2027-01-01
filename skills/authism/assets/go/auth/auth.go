// Package auth is a small auth backend to copy into your app and keep. references/spec.md says what it does
// and why; this is one way to do it.
//
//	settings, err := auth.ReadSettings(os.Getenv)
//	a, err := auth.New(settings, db)
//	defer a.Close()
//	mux.Handle("/auth", a.Handler())
//	mux.Handle("/auth/", a.Handler())
//	mux.Handle("POST /api/notes", a.SameSiteOnly(a.RequireUser(notes)))
package auth

import (
	"context"
	"crypto/ed25519"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Auth struct {
	settings *Settings
	db       *sql.DB
	turn     chan struct{} // SQLite only: one transaction at a time, in the order they came
	common   commonPasswords
	hasher   *hasher
	key      ed25519.PrivateKey // nil without the token add-on

	jobs   chan job        // what happens after an answer
	ctx    context.Context // for the work behind the requests; ends with Close
	giveUp context.CancelFunc
	work   sync.WaitGroup
	mu     sync.RWMutex // guards closed, and with it sending on jobs
	closed bool
	done   chan struct{} // closed by Close
}

// New needs the tables to exist.
//
// The database must hold a SQLite transaction's lock from its start, and check foreign keys:
// see how main.go opens it.
func New(settings *Settings, db *sql.DB) (*Auth, error) {
	a := &Auth{settings: settings, db: db, common: readCommonPasswords(commonPasswordFile), jobs: make(chan job, 1000), done: make(chan struct{})}
	if settings.confirm == "" {
		return nil, errors.New("the settings must come from ReadSettings")
	}
	if strings.HasPrefix(settings.DatabaseURL, "file:") {
		a.turn = make(chan struct{}, 1)
	}
	// Without this, Go ends the program when it writes a line and nobody reads its log any more.
	signal.Notify(make(chan os.Signal, 1), syscall.SIGPIPE)
	if settings.token != nil {
		a.key = ed25519.NewKeyFromSeed(settings.token.seed)
	}
	a.ctx, a.giveUp = context.WithCancel(context.Background())
	if err := a.cleanUp(a.ctx); err != nil {
		a.giveUp()
		return nil, err
	}
	a.hasher = newHasher()

	// Mail servers turn away someone who opens many connections at once.
	for range 5 {
		a.work.Go(a.doJobs)
	}
	a.work.Go(a.cleanUpHourly)
	if !settings.MustConfirm() {
		log.Print("auth: AUTH_CONFIRM_EMAIL=off: anyone can sign up with an address that isn't theirs")
	}
	return a, nil
}

// Close sends the mails that are still waiting, for 10 seconds at most: a silent mail server must
// not keep the program from ending. Stop the server first.
func (a *Auth) Close() {
	a.mu.Lock()
	if !a.closed {
		a.closed = true
		close(a.jobs)
		close(a.done)
	}
	a.mu.Unlock()
	defer time.AfterFunc(10*time.Second, a.giveUp).Stop()
	a.work.Wait()
	a.giveUp()
}

func (a *Auth) cleanUpHourly() {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-a.done:
			return
		case <-ticker.C:
			report("expired rows were not deleted", a.cleanUp(a.ctx))
		}
	}
}

type job struct {
	what string
	work func(ctx context.Context) error
}

// later does something after the answer, so nobody can time it.
func (a *Auth) later(what string, work func(ctx context.Context) error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.closed {
		log.Printf("auth: %s: the server is stopping", what)
		return
	}
	select {
	case a.jobs <- job{what, work}:
	default:
		log.Printf("auth: %s: too many are waiting", what)
	}
}

func (a *Auth) doJobs() {
	for job := range a.jobs {
		a.doJob(job)
	}
}

func (a *Auth) doJob(job job) {
	ctx, cancel := context.WithTimeout(a.ctx, time.Minute)
	defer cancel()
	defer func() {
		if v := recover(); v != nil { // one bad mail must not end the server
			log.Printf("auth: %s: panic: %T\n%s", job.what, v, debug.Stack())
		}
	}()
	err := job.work(ctx)
	if err != nil && a.ctx.Err() != nil {
		err = errors.New("the server is stopping")
	}
	report(job.what, err)
}

// Handler answers everything under /auth. Mount it at "/auth" and at "/auth/": Go's router tells them apart.
func (a *Auth) Handler() http.Handler {
	endpoints := http.NewServeMux()
	on := func(pattern string, h handler) { endpoints.Handle(pattern, a.guard(h)) }
	nothing := a.guard(func(http.ResponseWriter, *http.Request) error { return notFound() })
	endpoints.Handle("/", nothing)

	on("GET /auth/methods", a.getMethods)
	on("GET /auth", a.getSession)
	on("POST /auth/sign-up", a.postSignUp)
	on("POST /auth/sign-up/finish", a.postSignUpFinish)
	on("POST /auth/sign-in", a.postSignIn)
	on("POST /auth/sign-in/code", a.postCode)
	on("POST /auth/sign-in/code/finish", a.postCodeFinish)
	on("POST /auth/sign-in/token", a.postAppSignIn)
	on("POST /auth/sign-out", a.postSignOut)
	on("POST /auth/reset-password", a.postReset)
	on("POST /auth/reset-password/finish", a.postResetFinish)
	on("POST /auth/link", a.postLink)

	on("GET /auth/sessions", a.getSessions)
	on("DELETE /auth/sessions", a.deleteSessions)
	on("DELETE /auth/sessions/{id}", a.deleteSession)
	on("POST /auth/password", a.postPassword)
	on("POST /auth/email", a.postEmail)
	on("POST /auth/email/finish", a.postEmailFinish)
	on("DELETE /auth/user", a.deleteUser)

	on("GET /auth/sign-in/{provider}", a.leaveToSignIn)
	on("GET /auth/sign-in/{provider}/callback", a.getCallback)
	endpoints.Handle("POST /auth/sign-in/{provider}/callback", a.answer(a.postCallback)) // checks for itself
	on("POST /auth/providers/{provider}", a.postProvider)
	on("GET /auth/providers/{provider}", a.leaveToLink)
	on("POST /auth/providers/{provider}/finish", a.postAppLink)
	on("DELETE /auth/providers/{provider}", a.deleteProvider)

	organized := func(pattern string, h handler) { on(pattern, a.organized(h)) }
	organized("GET /auth/organizations", a.getOrganizations)
	organized("POST /auth/organizations", a.postOrganizations)
	organized("GET /auth/organizations/{organization}", a.getOrganization)
	organized("POST /auth/organizations/{organization}", a.postOrganization)
	organized("DELETE /auth/organizations/{organization}", a.deleteOrganization)
	organized("GET /auth/organizations/{organization}/members", a.getMembers)
	organized("POST /auth/organizations/{organization}/members/{user}", a.postMember)
	organized("DELETE /auth/organizations/{organization}/members/{user}", a.deleteMember)
	organized("GET /auth/organizations/{organization}/invitations", a.getInvitations)
	organized("POST /auth/organizations/{organization}/invitations", a.postInvitations)
	organized("DELETE /auth/organizations/{organization}/invitations/{invitation}", a.deleteInvitation)
	organized("POST /auth/invitation", a.postInvitation)
	organized("POST /auth/invitation/finish", a.postInvitationFinish)

	if a.key != nil {
		on("POST /auth/token", a.postToken)
		on("GET /auth/keys", a.getKeys)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isCleanPath(r.URL.Path) {
			nothing.ServeHTTP(w, r)
			return
		}
		endpoints.ServeHTTP(w, r)
	})
}

// SameSiteOnly refuses changes that another site asks for, and pages that pass for a phone app. Put it on
// your own endpoints too, also on those that change nothing.
func (a *Auth) SameSiteOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := a.checkSite(r); err != nil {
			answerError(w, err)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type userKey struct{}

// RequireUser lets only people who are signed in through. The next handler finds them with UserFrom.
func (a *Auth) RequireUser(next http.Handler) http.Handler { return a.require(a.needUser, next) }

// RequireFreshUser is for the dangerous endpoints: it wants a sign-in from the last 10 minutes.
func (a *Auth) RequireFreshUser(next http.Handler) http.Handler {
	return a.require(a.needFreshUser, next)
}

func (a *Auth) require(find func(http.ResponseWriter, *http.Request) (*signedIn, error), next http.Handler) http.Handler {
	return a.let(next, func(w http.ResponseWriter, r *http.Request) (context.Context, error) {
		who, err := find(w, r)
		if err != nil {
			return nil, err
		}
		return a.withUser(r.Context(), who)
	})
}

type organizationKey struct{}

// RequireMember lets only people through who are in the organization that the path names, as in
// "GET /api/organizations/{organization}/notes", with this role or a higher one. It asks every time, so
// someone who is taken out is out at once. The next handler finds them with UserFrom, and what they are in
// with OrganizationFrom.
func (a *Auth) RequireMember(least Role, next http.Handler) http.Handler {
	if least.rank() < 0 { // a slip in your code, found when the app starts: it would let every member in
		panic("auth: RequireMember wants auth.Member, auth.Admin or auth.Owner")
	}
	return a.let(next, func(w http.ResponseWriter, r *http.Request) (context.Context, error) {
		if !a.settings.organizations {
			return nil, methodOff()
		}
		who, err := a.needMember(w, r, least)
		if err != nil {
			return nil, err
		}
		return a.withUser(context.WithValue(r.Context(), organizationKey{}, who.organization), who.signedIn)
	})
}

// let answers with the refusal, or goes on with what check found.
func (a *Auth) let(next http.Handler, check func(http.ResponseWriter, *http.Request) (context.Context, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, err := check(w, r)
		if err != nil {
			report("a request failed", err)
			answerError(w, err)
			return
		}
		// The answer may carry the session cookie again. Set your own if you must, never a public one.
		w.Header().Set("Cache-Control", "private, no-store")
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (a *Auth) withUser(ctx context.Context, who *signedIn) (context.Context, error) {
	user, err := a.show(ctx, who.user)
	return context.WithValue(ctx, userKey{}, user), err
}

// UserFrom returns who RequireUser or RequireMember let through, or nil without them.
func UserFrom(ctx context.Context) *User {
	user, _ := ctx.Value(userKey{}).(*User)
	return user
}

// OrganizationFrom returns the organization that RequireMember looked at, with the role this person has in
// it, or nil without it.
func OrganizationFrom(ctx context.Context) *Organization {
	o, _ := ctx.Value(organizationKey{}).(*Organization)
	return o
}
