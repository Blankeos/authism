package auth

import (
	"context"
	"database/sql"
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
	user    *userRow
	session *Session
}

func (s *signedIn) isFresh() bool { return s.session.CreatedAt > now()-fresh }

// current finds who is signed in, or nil. Using a session keeps it alive, written at most once an hour.
func (a *Auth) current(w http.ResponseWriter, r *http.Request) (*signedIn, error) {
	token := readCookie(r, a.sessionCookie())
	if token == "" {
		return nil, nil
	}
	ctx, time := r.Context(), now()
	s := &Session{Current: true}
	var userID string
	err := a.db.QueryRowContext(ctx,
		"SELECT user_id, "+sessionColumns+" FROM auth_session WHERE token_hash = $1 AND expires_at > $2",
		hashSecret(token), time).Scan(append([]any{&userID}, s.into()...)...)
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
			"UPDATE auth_session SET last_used_at = $1, expires_at = $2 WHERE id = $3", time, expires, s.ID)
		if err != nil {
			return nil, err
		}
		if n, err := done.RowsAffected(); n == 0 {
			return nil, err // ended a moment ago
		}
		s.LastUsedAt, s.ExpiresAt = time, expires
		a.setCookie(w, a.sessionCookie(), token, expires-time)
	}
	return &signedIn{user, s}, nil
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
// looks whether the session is still there. Otherwise a stolen one could act just after a reset.
func hold(ctx context.Context, tx *sql.Tx, who *signedIn) (*userRow, error) {
	user, err := touchUser(ctx, tx, who.user.id)
	if err != nil {
		return nil, err
	}
	var alive int
	err = tx.QueryRowContext(ctx, "SELECT count(*) FROM auth_session WHERE id = $1 AND expires_at > $2",
		who.session.ID, now()).Scan(&alive)
	if err != nil {
		return nil, err
	}
	if user == nil || alive == 0 {
		return nil, signedOut()
	}
	return user, nil
}

// newSession carries a session out of its transaction, to be sent once that is done.
type newSession struct {
	token   string
	session *Session
}

// makeSession always makes a new token, and ends the session this browser had.
func (a *Auth) makeSession(ctx context.Context, tx *sql.Tx, r *http.Request, userID string) (*newSession, error) {
	if old := readCookie(r, a.sessionCookie()); old != "" {
		if err := endSession(ctx, tx, old); err != nil {
			return nil, err
		}
	}
	time, ip := now(), a.addressOf(r)
	made := &newSession{newSecret(), &Session{
		ID: newID(), CreatedAt: time, LastUsedAt: time, ExpiresAt: time + idle, IP: &ip, Current: true,
	}}
	if agent := cut(r.UserAgent(), 400); agent != "" {
		made.session.UserAgent = &agent
	}
	s := made.session
	_, err := tx.ExecContext(ctx, `
		INSERT INTO auth_session (id, token_hash, user_id, created_at, last_used_at, expires_at, ip, user_agent)
		VALUES ($1, $2, $3, $4, $4, $5, $6, $7)`,
		s.ID, hashSecret(made.token), userID, time, s.ExpiresAt, s.IP, s.UserAgent)
	return made, err
}

func endSession(ctx context.Context, q queryer, token string) error {
	_, err := q.ExecContext(ctx, "DELETE FROM auth_session WHERE token_hash = $1", hashSecret(token))
	return err
}

// endEverything ends a user's sessions, but the one with this id, and the links they were sent.
func endEverything(ctx context.Context, tx *sql.Tx, user *userRow, exceptSession string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM auth_session WHERE user_id = $1 AND id <> $2", user.id, exceptSession); err != nil {
		return err
	}
	query := "DELETE FROM auth_token WHERE user_id = $1"
	if user.fromMail == 0 {
		// Whoever was here first could otherwise kill each link before the owner of the inbox opens it.
		query += " AND purpose <> 'reset_password'"
	}
	_, err := tx.ExecContext(ctx, query, user.id)
	return err
}

// answerSignedIn sends the cookie, the user and the session.
func (a *Auth) answerSignedIn(w http.ResponseWriter, r *http.Request, user *userRow, made *newSession) error {
	shown, err := a.show(r.Context(), user)
	if err != nil {
		return err
	}
	a.sendSession(w, made)
	return answerJSON(w, 200, map[string]any{"user": shown, "session": made.session})
}

func (a *Auth) show(ctx context.Context, u *userRow) (*User, error) {
	providers, err := linkedProviders(ctx, a.db, u.id)
	if err != nil {
		return nil, err
	}
	return &User{u.id, orNull(u.email), u.confirmedAt != nil, u.name, u.picture, u.createdAt, u.passwordHash != nil, providers}, nil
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
