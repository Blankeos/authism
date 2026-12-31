package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
)

const (
	idle    = 7 * day
	longest = 30 * day
	fresh   = 10 * minute
)

// User and Session are what the endpoints answer, and what your own endpoints get.
type User struct {
	ID             string   `json:"id"`
	Email          *string  `json:"email"`           // nil when nobody proved one
	EmailConfirmed bool     `json:"email_confirmed"` // when false, the address is only what someone typed
	Name           *string  `json:"name"`            // what someone typed: escape it
	Picture        *string  `json:"picture"`         // an https address
	CreatedAt      int64    `json:"created_at"`
	HasPassword    bool     `json:"has_password"`
	Providers      []string `json:"providers"`
}

type Session struct {
	ID         string  `json:"id"`
	CreatedAt  int64   `json:"created_at"`
	LastUsedAt int64   `json:"last_used_at"`
	ExpiresAt  int64   `json:"expires_at"`
	IP         *string `json:"ip"`
	UserAgent  *string `json:"user_agent"`
	Current    bool    `json:"current"`
}

const sessionColumns = "id, created_at, last_used_at, expires_at, ip, user_agent"

func (s *Session) into() []any {
	return []any{&s.ID, &s.CreatedAt, &s.LastUsedAt, &s.ExpiresAt, &s.IP, &s.UserAgent}
}

// signedIn is the person behind a request.
type signedIn struct {
	user      *userRow
	session   *Session
	tokenHash string  // of the cookie that this request came with
	provider  *string // what opened the session, or nil for a password. Only hold reads it
}

func (s *signedIn) isFresh() bool { return s.session.CreatedAt > now()-fresh }

// current finds who is signed in, or nil. Using a session keeps it alive, written at most once an hour.
func (a *Auth) current(w http.ResponseWriter, r *http.Request) (*signedIn, error) {
	token := readCookie(r, a.sessionCookie())
	if token == "" {
		return nil, nil
	}
	ctx, time, hash := r.Context(), now(), hashSecret(token)
	s := &Session{Current: true}
	var userID string
	err := a.db.QueryRowContext(ctx,
		"SELECT user_id, "+sessionColumns+" FROM auth_session WHERE token_hash = $1 AND expires_at > $2",
		hash, time).Scan(append([]any{&userID}, s.into()...)...)
	if s, err = orNone(s, err); s == nil {
		return nil, err
	}
	user, err := scanUser(a.db.QueryRowContext(ctx, "SELECT "+userColumns+" FROM auth_user WHERE id = $1", userID))
	if user == nil {
		return nil, err
	}

	if s.LastUsedAt <= time-hour {
		expires := min(time+idle, s.CreatedAt+longest)
		done, err := a.db.ExecContext(ctx,
			"UPDATE auth_session SET last_used_at = $1, expires_at = $2 WHERE token_hash = $3", time, expires, hash)
		if err != nil {
			return nil, err
		}
		if n, err := done.RowsAffected(); n == 0 {
			return nil, err // ended a moment ago, or has another token now
		}
		s.LastUsedAt, s.ExpiresAt = time, expires
		a.setCookie(w, a.sessionCookie(), token, expires-time)
	}
	return &signedIn{user: user, session: s, tokenHash: hash}, nil
}

func (a *Auth) needUser(w http.ResponseWriter, r *http.Request) (*signedIn, error) {
	who, err := a.current(w, r)
	if err == nil && who == nil {
		err = signedOut()
	}
	return who, err
}

// needFreshUser is for changes that could lock the owner out.
func (a *Auth) needFreshUser(w http.ResponseWriter, r *http.Request) (*signedIn, error) {
	who, err := a.needUser(w, r)
	if err == nil && !who.isFresh() {
		return nil, signInAgain()
	}
	return who, err
}

// hold starts a change made by someone signed in: it waits for other changes to this user, then
// looks whether the session is still there, with the token that this request came with. Otherwise a
// stolen one could act just after a reset, and a copied cookie just after an unlink.
func hold(ctx context.Context, tx *sql.Tx, who *signedIn) (*userRow, error) {
	user, err := touchUser(ctx, tx, who.user.id)
	if err != nil {
		return nil, err
	}
	err = tx.QueryRowContext(ctx, "SELECT provider FROM auth_session WHERE token_hash = $1 AND expires_at > $2",
		who.tokenHash, now()).Scan(&who.provider)
	if user == nil || errors.Is(err, sql.ErrNoRows) {
		return nil, signedOut()
	}
	return user, err
}

// newSession carries a session out of its transaction, to be sent once that is done.
type newSession struct {
	token     string
	session   *Session
	providers []string // the user's, for the answer: a read after the commit could still fail
}

// makeSession always makes a new token. provider is what opened it, or nil for a password or a link.
func (a *Auth) makeSession(ctx context.Context, tx *sql.Tx, r *http.Request, userID string, provider *string) (*newSession, error) {
	time, ip := now(), a.addressOf(r)
	providers, err := linkedProviders(ctx, tx, userID)
	if err != nil {
		return nil, err
	}
	made := &newSession{newSecret(), &Session{
		ID: newID(), CreatedAt: time, LastUsedAt: time, ExpiresAt: time + idle, IP: &ip, Current: true,
	}, providers}
	if agent := cut(r.UserAgent(), 400); agent != "" {
		made.session.UserAgent = &agent
	}
	s := made.session
	_, err = tx.ExecContext(ctx, `
		INSERT INTO auth_session (id, token_hash, user_id, created_at, last_used_at, expires_at, ip, user_agent, provider)
		VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8)`,
		s.ID, hashSecret(made.token), userID, time, s.ExpiresAt, s.IP, s.UserAgent, provider)
	return made, err
}

func endSession(ctx context.Context, q queryer, token string) error {
	_, err := q.ExecContext(ctx, "DELETE FROM auth_session WHERE token_hash = $1", hashSecret(token))
	return err
}

// changeToken gives a session a new token. A copy of the old cookie opens nothing after that.
func changeToken(ctx context.Context, tx *sql.Tx, session *Session) (*newSession, error) {
	made := &newSession{token: newSecret(), session: session}
	_, err := tx.ExecContext(ctx, "UPDATE auth_session SET token_hash = $1 WHERE id = $2", hashSecret(made.token), session.ID)
	return made, err
}

// cameWith is the provider that this browser came into this very account with, or "".
func (a *Auth) cameWith(ctx context.Context, tx *sql.Tx, r *http.Request, userID string) (string, error) {
	var provider string
	err := tx.QueryRowContext(ctx,
		"SELECT COALESCE(provider, '') FROM auth_session WHERE token_hash = $1 AND user_id = $2 AND expires_at > $3",
		hashSecret(readCookie(r, a.sessionCookie())), userID, now()).Scan(&provider)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return provider, err
}

// endEverything ends a user's sessions, but the one with this id, and every link but the resets.
// Those end only with a finished reset: they are how the owner of the inbox gets in, whoever else is
// in the account now.
func endEverything(ctx context.Context, tx *sql.Tx, userID, exceptSession string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM auth_session WHERE user_id = $1 AND id <> $2", userID, exceptSession); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "DELETE FROM auth_token WHERE user_id = $1 AND purpose <> $2", userID, resetPassword)
	return err
}

// answerSignedIn sends the cookie, the user and the session.
func (a *Auth) answerSignedIn(w http.ResponseWriter, r *http.Request, user *userRow, made *newSession) error {
	a.signIn(w, r, made)
	return answerJSON(w, 200, map[string]any{"user": user.shown(made.providers), "session": made.session})
}

func (a *Auth) show(ctx context.Context, u *userRow) (*User, error) {
	providers, err := linkedProviders(ctx, a.db, u.id)
	if err != nil {
		return nil, err
	}
	return u.shown(providers), nil
}

func (u *userRow) shown(providers []string) *User {
	return &User{u.id, orNull(u.email), u.confirmedAt != nil, u.name, u.picture, u.createdAt, u.passwordHash != nil, providers}
}

// signIn follows the transaction: it ends the session this browser had, and gives it the new one.
func (a *Auth) signIn(w http.ResponseWriter, r *http.Request, made *newSession) {
	if old := readCookie(r, a.sessionCookie()); old != "" {
		a.afterwards(r.Context(), "an old session was not ended", func(ctx context.Context) error { return endSession(ctx, a.db, old) })
	}
	a.sendSession(w, made)
}

func (a *Auth) sendSession(w http.ResponseWriter, made *newSession) {
	a.setCookie(w, a.sessionCookie(), made.token, made.session.ExpiresAt-now())
}

func (a *Auth) clearSession(w http.ResponseWriter) { a.setCookie(w, a.sessionCookie(), "", -1) }

// __Host- keeps subdomains and plain-http pages from planting a cookie. Browsers want https for it.
func (a *Auth) cookieName(name string) string {
	if a.settings.https() {
		return "__Host-" + name
	}
	return name
}

func (a *Auth) sessionCookie() string { return a.cookieName("auth_session") }
func (a *Auth) flowCookie() string    { return a.cookieName("auth_flow") }

// setCookie clears the cookie when seconds is negative.
func (a *Auth) setCookie(w http.ResponseWriter, name, value string, seconds int64) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: value, Path: "/", MaxAge: int(seconds),
		HttpOnly: true, Secure: a.settings.https(), SameSite: http.SameSiteLaxMode,
	})
}

// readCookie returns "" for anything this server can't have made.
func readCookie(r *http.Request, name string) string {
	cookie, err := r.Cookie(name)
	if err != nil || !isSecret(cookie.Value) {
		return ""
	}
	return cookie.Value
}
