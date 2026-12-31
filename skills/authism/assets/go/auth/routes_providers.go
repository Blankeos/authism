package auth

import (
	"context"
	"database/sql"
	"encoding/json/jsontext"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"authism/auth/emails"
)

// failed ends a visit to a provider with one of the fixed codes the sign-in page knows.
type failed string

func (f failed) Error() string { return string(f) }

const (
	cancelled        failed = "sign_in_cancelled"
	expired          failed = "sign_in_expired"
	wentWrong        failed = "sign_in_failed"
	accountExists    failed = "account_exists"
	alreadyLinked    failed = "already_linked"
	mustConfirmFirst failed = "confirm_email"
)

func (a *Auth) postStart(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	p, known := a.provider(r.PathValue("provider"))
	if !known {
		return notFound()
	}
	if p == nil {
		return methodOff()
	}
	var body struct {
		ReturnTo *string `json:"return_to"`
		Link     *bool   `json:"link"`
	}
	if err := readFields(r, &body); err != nil {
		return err
	}
	returnTo := "/"
	if body.ReturnTo != nil {
		returnTo = *body.ReturnTo
	}
	if !isPathHere(returnTo) {
		return badRequest()
	}
	var userID *string
	if body.Link != nil && *body.Link {
		who, err := a.needFreshUser(w, r)
		if err != nil {
			return err
		}
		userID = &who.user.id
	}

	if err := a.countStart(ctx, networkOf(a.addressOf(r))); err != nil {
		return err
	}
	state, verifier, nonce, browser := newSecret(), newSecret(), newSecret(), newSecret()
	address, err := a.goTo(ctx, p, state, verifier, nonce)
	if err != nil {
		return err
	}
	_, err = a.db.ExecContext(ctx, `
		INSERT INTO auth_flow (state_hash, browser_hash, provider, verifier, nonce, return_to, user_id, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		hashSecret(state), hashSecret(browser), p.id, verifier, nonce, returnTo, userID, now()+10*minute)
	if err != nil {
		if userID != nil { // the account may have been deleted a moment ago
			if _, gone := a.needUser(w, r); gone != nil {
				return gone
			}
		}
		return err
	}
	a.setCookie(w, a.flowCookie(), browser, 10*minute)
	return answerJSON(w, 200, map[string]string{"url": address})
}

// isPathHere accepts a path in this app: one slash, then nothing a browser could read as another site.
func isPathHere(path string) bool {
	return len(path) <= 512 && strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//") &&
		!strings.Contains(path, `\`) && isPrintable(path)
}

type flow struct {
	verifier, nonce, returnTo string
	userID                    *string // who is linking
}

func (a *Auth) getCallback(w http.ResponseWriter, r *http.Request) error {
	p, known := a.provider(r.PathValue("provider"))
	// A look with HEAD, as some previews and scanners do, must not use the visit up.
	if !known || r.Method == http.MethodHead {
		return notFound()
	}
	if p == nil {
		return methodOff()
	}
	visit, err := a.useFlow(r, p)
	a.setCookie(w, a.flowCookie(), "", -1)
	if err == nil {
		err = a.finishVisit(w, r, p, visit)
	}

	to := "/"
	if visit != nil {
		to = visit.returnTo
	}
	if err != nil {
		var code failed
		if !errors.As(err, &code) {
			code = wentWrong
			log.Printf("auth: %s sign-in failed: %v", p.id, err)
		}
		if visit == nil || visit.userID == nil {
			to = "/sign-in"
		}
		to = withError(to, code)
	}
	w.Header().Set("Location", a.settings.URL+to)
	w.WriteHeader(http.StatusFound)
	return nil
}

// withError puts the code in a path's query, in place of one that was there.
func withError(path string, code failed) string {
	path, fragment, hasFragment := strings.Cut(path, "#")
	path, query, _ := strings.Cut(path, "?")
	path += "?" + without(query, func(name string) bool { return name == "error" }) + "error=" + string(code)
	if hasFragment {
		path += "#" + fragment
	}
	return path
}

// without leaves the fields that drop picks out of a query. The others stay as they were written, each
// with an & after it, ready for more.
func without(query string, drop func(name string) bool) string {
	kept := ""
	for part := range strings.SplitSeq(query, "&") {
		name, _, _ := strings.Cut(part, "=")
		if plain, err := url.QueryUnescape(name); err == nil {
			name = plain
		}
		if part != "" && !drop(name) {
			kept += part + "&"
		}
	}
	return kept
}

// useFlow finds the visit this browser started, and uses it up. Another browser doesn't.
func (a *Auth) useFlow(r *http.Request, p *provider) (*flow, error) {
	state, browser := r.URL.Query().Get("state"), readCookie(r, a.flowCookie())
	if !isSecret(state) || browser == "" {
		return nil, expired
	}
	var f flow
	found, err := orNone(&f, a.db.QueryRowContext(r.Context(), `
		DELETE FROM auth_flow WHERE state_hash = $1 AND browser_hash = $2 AND provider = $3 AND expires_at > $4
		RETURNING verifier, nonce, return_to, user_id`, hashSecret(state), hashSecret(browser), p.id, now()).
		Scan(&f.verifier, &f.nonce, &f.returnTo, &f.userID))
	if err == nil && found == nil {
		return nil, expired
	}
	return found, err
}

func (a *Auth) finishVisit(w http.ResponseWriter, r *http.Request, p *provider, visit *flow) error {
	ctx, query := r.Context(), r.URL.Query()
	if query.Has("error") {
		if said := query.Get("error"); said == "access_denied" || slices.Contains(p.Cancelled, said) {
			return cancelled
		}
		return wentWrong
	}
	if query.Get("code") == "" {
		return wentWrong
	}
	callback := map[string]string{}
	for _, name := range p.Callback {
		callback[name] = query.Get(name)
	}
	who, err := a.ask(ctx, p, query.Get("code"), visit.verifier, visit.nonce, callback)
	if err != nil {
		return err
	}
	if visit.userID != nil {
		return a.linkTo(w, r, p, who, *visit.userID)
	}

	user, made, err := a.comeIn(ctx, r, p, who)
	if err != nil {
		return err
	}
	if made == nil {
		if err := a.askToConfirm(ctx, networkOf(a.addressOf(r)), user); err != nil {
			return err
		}
		return mustConfirmFirst
	}
	a.signIn(w, r, made)
	return nil
}

func identityOwner(ctx context.Context, q queryer, p *provider, who *person) (string, error) {
	var id string
	err := q.QueryRowContext(ctx,
		"SELECT user_id FROM auth_identity WHERE provider = $1 AND provider_user_id = $2", p.id, who.id).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// addIdentity returns false when this identity, or this user's place for this provider, is taken.
func addIdentity(ctx context.Context, tx *sql.Tx, p *provider, who *person, userID string) (bool, error) {
	done, err := tx.ExecContext(ctx, `
		INSERT INTO auth_identity (provider, provider_user_id, user_id, created_at) VALUES ($1, $2, $3, $4)
		ON CONFLICT DO NOTHING`, p.id, who.id, userID, now())
	if err != nil {
		return false, err
	}
	n, err := done.RowsAffected()
	return n == 1, err
}

// comeIn knows people by the provider's permanent id. Someone new whose email has an account comes
// into that one only when both sides are proven: the account's address, and the provider's word for
// it. No session comes back when the account must confirm first.
func (a *Auth) comeIn(ctx context.Context, r *http.Request, p *provider, who *person) (*userRow, *newSession, error) {
	user, made, err := a.comeInOnce(ctx, r, p, who)
	if err != error(accountExists) {
		return user, made, err
	}
	// Two first visits at the same moment: the other one was quicker, and this person is known by now.
	if owner, err := identityOwner(ctx, a.db, p, who); err != nil || owner == "" {
		return nil, nil, errors.Join(err, accountExists)
	}
	return a.comeInOnce(ctx, r, p, who)
}

func (a *Auth) comeInOnce(ctx context.Context, r *http.Request, p *provider, who *person) (user *userRow, made *newSession, err error) {
	joined := false
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		owner, err := identityOwner(ctx, tx, p, who)
		if err != nil {
			return err
		}
		if owner != "" {
			if user, err = touchUser(ctx, tx, owner); err != nil {
				return err
			}
			// Unlinked while we waited for the row?
			still, err := identityOwner(ctx, tx, p, who)
			if err != nil {
				return err
			}
			if user == nil || still != owner {
				return wentWrong
			}
			if a.mustConfirm(user) {
				return nil
			}
		} else {
			if user, joined, err = a.findOrAdd(ctx, tx, who); err != nil {
				return err
			}
			added, err := addIdentity(ctx, tx, p, who, user.id)
			if err != nil {
				return err
			}
			if !added { // known by now, or the account has another one of this provider
				return accountExists
			}
		}
		made, err = a.makeSession(ctx, tx, r, user.id, &p.id)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	if joined {
		others := slices.DeleteFunc(slices.Clone(made.providers), func(id string) bool { return id == p.id })
		names := a.namesOf(others)
		if user.passwordHash != nil { // whoever had the account before may know it
			names = slices.Insert(names, 0, emails.Password)
		}
		a.mailNotice(user, p.Name+" was linked to your account, because it has the same email.", emails.AdviceUnlink, names...)
	}
	return user, made, nil
}

// findOrAdd returns the account that a proven email opens, or else a new one.
func (a *Auth) findOrAdd(ctx context.Context, tx *sql.Tx, who *person) (user *userRow, joined bool, err error) {
	if who.email != "" && a.settings.linkByEmail {
		// One write, so that it is still true while we hold the row.
		user, err = scanUser(tx.QueryRowContext(ctx, `
			UPDATE auth_user SET updated_at = $1 WHERE email = $2 AND email_confirmed_at IS NOT NULL AND auto_link = 1
			RETURNING `+userColumns, now(), who.email))
		if err != nil || user != nil {
			return user, true, err
		}
	}
	if who.claimed != "" {
		taken, err := findUser(ctx, tx, who.claimed)
		if err != nil {
			return nil, false, err
		}
		if taken != nil {
			return nil, false, accountExists
		}
	}
	// The claimed address is not kept: it would take the place of whoever it belongs to.
	fresh := userRow{email: who.email, name: who.name, picture: who.picture}
	if who.email != "" {
		proven := now()
		fresh.confirmedAt = &proven
	}
	if user, err = addUser(ctx, tx, fresh); err == nil && user == nil {
		err = accountExists
	}
	return user, false, err
}

func (a *Auth) linkTo(w http.ResponseWriter, r *http.Request, p *provider, who *person, userID string) error {
	ctx := r.Context()
	current, err := a.current(w, r)
	if err != nil {
		return err
	}
	if current == nil || current.user.id != userID {
		return expired
	}
	var user *userRow
	added := false
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, current); err != nil {
			return err
		}
		if added, err = addIdentity(ctx, tx, p, who, userID); err != nil || added {
			return err
		}
		owner, err := identityOwner(ctx, tx, p, who)
		if err == nil && owner != userID {
			return alreadyLinked
		}
		return err
	})
	if err != nil {
		var no *refusal
		if errors.As(err, &no) { // signed out a moment ago
			return expired
		}
		return err
	}
	if added {
		a.mailNotice(user, p.Name+" was linked to your account.", emails.AdviceUnlink)
	}
	return nil
}

// postCallback is for a provider that comes back with a form, as another site's POST. That brings no
// cookies, so it only turns into the usual visit, which does all the checking.
func (a *Auth) postCallback(w http.ResponseWriter, r *http.Request) error {
	p, known := a.provider(r.PathValue("provider"))
	if p == nil || !p.FormPost {
		no := notFound()
		if known && p == nil {
			no = methodOff()
		}
		return a.checked(func(http.ResponseWriter, *http.Request) error { return no })(w, r)
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, largestBody+1))
	if err != nil {
		return badRequest()
	}
	if len(body) > largestBody {
		return tooLarge()
	}
	form, _ := url.ParseQuery(string(body)) // what can be read of it is enough
	next := map[string]string{}
	for _, name := range append([]string{"state", "code", "error"}, p.Callback...) {
		value := form.Get(name)
		if value == "" && name == "name" {
			value = nameIn(form.Get("user"))
		}
		if value != "" {
			next[name] = value
		}
	}
	w.Header().Set("Location", a.callbackURL(p)+"?"+escapeAll(next))
	w.WriteHeader(http.StatusSeeOther)
	return nil
}

// nameIn reads the name that Apple tells only here, only the first time, inside JSON. The email
// beside it is unsigned, and stays out of the address.
func nameIn(user string) string {
	said := told{"user": jsontext.Value(user)}
	return cut(strings.TrimSpace(said.text("user.name.firstName")+" "+said.text("user.name.lastName")), 200)
}
