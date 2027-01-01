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
	tooManyStarts    failed = "too_many_requests"
)

// needProvider finds the one in the address, if it is on.
func (a *Auth) needProvider(r *http.Request) (*provider, error) {
	p, known := a.provider(r.PathValue("provider"))
	if !known {
		return nil, notFound()
	}
	if p == nil {
		return nil, methodOff()
	}
	return p, nil
}

// leaveToSignIn is a plain link, <a href="/auth/sign-in/google">. An app opens it in the phone's browser,
// with its own address.
func (a *Auth) leaveToSignIn(w http.ResponseWriter, r *http.Request) error {
	return a.leave(w, r, toSignIn)
}

// leaveToLink is only for an app: it finds out who the person is at the provider. The app then links that,
// with its own token.
func (a *Auth) leaveToLink(w http.ResponseWriter, r *http.Request) error {
	return a.leave(w, r, toLink)
}

func (a *Auth) leave(w http.ResponseWriter, r *http.Request, purpose string) error {
	// Whatever only looks or reads ahead must not take the place of a visit under way.
	if _, known := a.provider(r.PathValue("provider")); known && !isVisit(r) {
		return notFound()
	}
	p, err := a.needProvider(r)
	if err != nil {
		return err
	}
	if isApp(r) { // the phone's browser goes here, not the app
		return badRequest()
	}
	query, unreadable := url.ParseQuery(r.URL.RawQuery)
	next := flow{purpose: purpose, redirectURL: "/"}
	if query.Has("redirect_url") {
		next.redirectURL = query.Get("redirect_url")
	}
	toApp := slices.Contains(a.settings.appURLs, next.redirectURL)
	// Another site can't sign anyone in here: its link leads to the page where the person chooses. A phone's
	// browser may call the app another site too. That is fine: only the app that started gets something.
	if site := r.Header.Get("Sec-Fetch-Site"); !toApp && site != "" && site != "same-origin" && site != "none" {
		return a.redirect(w, "/sign-in")
	}
	if unreadable != nil || !toApp && (purpose == toLink || !isPathHere(next.redirectURL)) {
		return badRequest()
	}
	if next.challenge, err = readChallenge(query, toApp); err != nil {
		return err
	}

	address, err := a.leaveFor(w, r, p, &next, nil)
	if err != nil {
		code := wentWrong
		if _, full := errors.AsType[*refusal](err); full {
			code = tooManyStarts
		} else {
			log.Printf("auth: leaving for %s failed: %v", p.id, err)
		}
		to := "/sign-in"
		if toApp {
			to = next.redirectURL
		}
		return a.redirect(w, withQuery(to, "error", string(code)))
	}
	return a.redirect(w, address)
}

// isVisit says whether a person is going there. Browsers say what a request is for. Programs and old
// browsers say nothing.
func isVisit(r *http.Request) bool {
	return r.Method != http.MethodHead && or(r.Header.Get("Sec-Fetch-Dest"), "document") == "document" &&
		!strings.HasPrefix(r.Header.Get("Sec-Purpose"), "prefetch")
}

// readChallenge wants one from every app, and only S256: the code alone must be worth nothing. A page never
// has one, because it must never get a code in its address.
func readChallenge(query url.Values, toApp bool) (*string, error) {
	if !toApp {
		if query.Has("code_challenge") || query.Has("code_challenge_method") {
			return nil, badRequest()
		}
		return nil, nil
	}
	challenge := query.Get("code_challenge")
	if !isSecret(challenge) || query.Has("code_challenge_method") && query.Get("code_challenge_method") != "S256" {
		return nil, badRequest()
	}
	return &challenge, nil
}

// postProvider starts linking. That changes an account, so it takes a POST from our own page, which then
// goes to the address in the answer.
func (a *Auth) postProvider(w http.ResponseWriter, r *http.Request) error {
	p, err := a.needProvider(r)
	if err != nil {
		return err
	}
	if isApp(r) { // the browser it opens has none of its cookies, so it starts with the link above
		return badRequest()
	}
	var body struct {
		RedirectURL *string `json:"redirect_url"`
	}
	if err := readFields(r, &body); err != nil {
		return err
	}
	next := flow{purpose: toLink, redirectURL: "/"}
	if body.RedirectURL != nil {
		next.redirectURL = *body.RedirectURL
	}
	if !isPathHere(next.redirectURL) {
		return badRequest()
	}
	who, err := a.needFreshUser(w, r)
	if err != nil {
		return err
	}
	address, err := a.leaveFor(w, r, p, &next, who)
	if err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]string{"url": address})
}

// leaveFor remembers the visit, gives this browser its cookie, and returns the provider's address.
func (a *Auth) leaveFor(w http.ResponseWriter, r *http.Request, p *provider, next *flow, who *signedIn) (string, error) {
	ctx := r.Context()
	if err := a.countStart(ctx, networkOf(a.addressOf(r))); err != nil {
		return "", err
	}
	state, browser := newSecret(), newSecret()
	next.verifier, next.nonce = newSecret(), newSecret()
	address, err := a.goTo(ctx, p, state, next.verifier, next.nonce)
	if err != nil {
		return "", err
	}
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if who != nil { // signed out or deleted, while the provider was asked for its address?
			user, err := hold(ctx, tx, who)
			if err != nil {
				return err
			}
			next.userID = &user.id
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO auth_flow (state_hash, browser_hash, provider, purpose, verifier, nonce, redirect_url, code_challenge, user_id, expires_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			hashSecret(state), hashSecret(browser), p.id, next.purpose, next.verifier, next.nonce, next.redirectURL, next.challenge, next.userID,
			now()+10*minute)
		return err
	})
	if err != nil {
		return "", err
	}
	a.setCookie(w, a.flowCookie(next.challenge != nil), browser, 10*minute)
	return address, nil
}

// isPathHere accepts a path in this app: one slash, then nothing a browser could read as another site.
func isPathHere(path string) bool {
	return len(path) <= 512 && strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//") &&
		!strings.Contains(path, `\`) && isPrintable(path)
}

const (
	toSignIn = "sign_in"
	toLink   = "link"
)

// flow is a browser that is at a provider.
type flow struct {
	purpose         string // toSignIn or toLink
	verifier, nonce string
	redirectURL     string  // a path here, or an app's address
	challenge       *string // an app's
	userID          *string // who is linking in a browser
}

func (a *Auth) getCallback(w http.ResponseWriter, r *http.Request) error {
	p, err := a.needProvider(r)
	if err != nil {
		return err
	}
	if r.Method == http.MethodHead { // some previews and scanners look: it must not use the visit up
		return notFound()
	}
	if isApp(r) {
		return badRequest()
	}
	visit, err := a.useFlow(r, p)
	// Any site can send someone here. Another visit of theirs, still under way, must not end with it.
	if visit != nil {
		a.setCookie(w, a.flowCookie(visit.challenge != nil), "", -1)
	}
	to := ""
	if err == nil {
		to, err = a.finishVisit(w, r, p, visit)
	}
	if err != nil {
		var code failed
		if !errors.As(err, &code) {
			code = wentWrong
			log.Printf("auth: %s sign-in failed: %v", p.id, err)
		}
		to = "/sign-in"
		if visit != nil && (visit.userID != nil || visit.challenge != nil) {
			to = visit.redirectURL
		}
		to = withQuery(to, "error", string(code))
	}
	return a.redirect(w, to)
}

// redirect goes to a path here, or to an address that is whole already.
func (a *Auth) redirect(w http.ResponseWriter, to string) error {
	if strings.HasPrefix(to, "/") {
		to = a.settings.URL + to
	}
	w.Header().Set("Location", to)
	w.WriteHeader(http.StatusFound)
	return nil
}

// withQuery puts a field at the end of an address's query, in place of one that was there.
func withQuery(address, name, value string) string {
	address, fragment, hasFragment := strings.Cut(address, "#")
	address, query, _ := strings.Cut(address, "?")
	address += "?" + without(query, func(one string) bool { return one == name }) + name + "=" + value
	if hasFragment {
		address += "#" + fragment
	}
	return address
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

// useFlow finds the visit this browser started, for a page or for an app, and uses it up. Another browser
// doesn't.
func (a *Auth) useFlow(r *http.Request, p *provider) (*flow, error) {
	state := r.URL.Query().Get("state")
	page, app := readCookie(r, a.flowCookie(false)), readCookie(r, a.flowCookie(true))
	if !isSecret(state) || page == "" && app == "" {
		return nil, expired
	}
	var f flow
	found, err := orNone(&f, a.db.QueryRowContext(r.Context(), `
		DELETE FROM auth_flow WHERE state_hash = $1 AND browser_hash IN ($2, $3) AND provider = $4 AND expires_at > $5
		RETURNING purpose, verifier, nonce, redirect_url, code_challenge, user_id`,
		hashSecret(state), hashSecret(page), hashSecret(app), p.id, now()).
		Scan(&f.purpose, &f.verifier, &f.nonce, &f.redirectURL, &f.challenge, &f.userID))
	if err == nil && found == nil {
		return nil, expired
	}
	return found, err
}

// finishVisit decides what the visit was for, and returns where to go now.
func (a *Auth) finishVisit(w http.ResponseWriter, r *http.Request, p *provider, visit *flow) (to string, err error) {
	ctx, query := r.Context(), r.URL.Query()
	if query.Has("error") {
		if said := query.Get("error"); said == "access_denied" || slices.Contains(p.Cancelled, said) {
			return "", cancelled
		}
		return "", wentWrong
	}
	if query.Get("code") == "" {
		return "", wentWrong
	}
	callback := map[string]string{}
	for _, name := range p.Callback {
		callback[name] = query.Get(name)
	}
	who, err := a.ask(ctx, p, query.Get("code"), visit.verifier, visit.nonce, callback)
	if err != nil {
		return "", err
	}

	if visit.userID != nil {
		return visit.redirectURL, a.linkTo(w, r, p, who, *visit.userID)
	}
	if visit.purpose == toLink { // nobody is linked here: the app does that, with its own token
		var code string
		err := a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
			code, err = makeAppCode(ctx, tx, *visit.challenge, appCode{purpose: appLink, provider: p.id, providerUserID: &who.id})
			return err
		})
		return withQuery(visit.redirectURL, "code", code), err
	}

	// An app gets a code to trade. The browser it came through stays as it is, signed in or not.
	var made *newSession
	var code string
	user, err := a.comeIn(ctx, p, who, func(ctx context.Context, tx *sql.Tx, userID string) (err error) {
		if visit.challenge != nil {
			code, err = makeAppCode(ctx, tx, *visit.challenge, appCode{purpose: appSignIn, provider: p.id, userID: &userID})
		} else {
			made, err = a.makeSession(ctx, tx, r, userID, &p.id)
		}
		return err
	})
	if err != nil {
		return "", err
	}
	if made == nil && code == "" {
		if err := a.askToConfirm(ctx, networkOf(a.addressOf(r)), user); err != nil {
			return "", err
		}
		return "", mustConfirmFirst
	}
	if made == nil {
		return withQuery(visit.redirectURL, "code", code), nil
	}
	a.signIn(w, r, made)
	return visit.redirectURL, nil
}

func identityOwner(ctx context.Context, q queryer, p *provider, providerUserID string) (string, error) {
	var id string
	err := q.QueryRowContext(ctx,
		"SELECT user_id FROM auth_account WHERE provider = $1 AND provider_user_id = $2", p.id, providerUserID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// addIdentity returns false when this identity, or this user's place for this provider, is taken.
func addIdentity(ctx context.Context, tx *sql.Tx, p *provider, providerUserID, userID string) (bool, error) {
	done, err := tx.ExecContext(ctx, `
		INSERT INTO auth_account (provider, provider_user_id, user_id, created_at) VALUES ($1, $2, $3, $4)
		ON CONFLICT DO NOTHING`, p.id, providerUserID, userID, now())
	if err != nil {
		return false, err
	}
	n, err := done.RowsAffected()
	return n == 1, err
}

// opener gives whoever came in what they get, a session or a code, in the same transaction.
type opener func(ctx context.Context, tx *sql.Tx, userID string) error

// comeIn knows people by the provider's permanent id. Someone new whose email has an account comes
// into that one only when both sides are proven: the account's address, and the provider's word for
// it. Nothing is opened when the account must confirm first.
func (a *Auth) comeIn(ctx context.Context, p *provider, who *person, open opener) (*userRow, error) {
	user, err := a.comeInOnce(ctx, p, who, open)
	if err != error(accountExists) {
		return user, err
	}
	// Two first visits at the same moment: the other one was quicker, and this person is known by now.
	if owner, err := identityOwner(ctx, a.db, p, who.id); err != nil {
		return nil, err
	} else if owner == "" {
		return nil, accountExists
	}
	return a.comeInOnce(ctx, p, who, open)
}

func (a *Auth) comeInOnce(ctx context.Context, p *provider, who *person, open opener) (user *userRow, err error) {
	joined := false
	var others []string
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		owner, err := identityOwner(ctx, tx, p, who.id)
		if err != nil {
			return err
		}
		if owner != "" {
			if user, err = touchUser(ctx, tx, owner); err != nil {
				return err
			}
			// Unlinked while we waited for the row?
			still, err := identityOwner(ctx, tx, p, who.id)
			if err != nil {
				return err
			}
			if user == nil || still != owner {
				return wentWrong
			}
			if a.mustConfirm(user) {
				return nil
			}
			return open(ctx, tx, user.id)
		}
		if user, joined, err = a.findOrAdd(ctx, tx, who); err != nil {
			return err
		}
		added, err := addIdentity(ctx, tx, p, who.id, user.id)
		if err != nil {
			return err
		}
		if !added { // known by now, or the account has another one of this provider
			return accountExists
		}
		if joined {
			if others, err = a.waysIn(ctx, tx, user.id, p.id); err != nil {
				return err
			}
		}
		return open(ctx, tx, user.id)
	})
	if err != nil {
		return nil, err
	}
	if joined {
		a.mailNotice(user, p.Name+" was linked to your account, because it has the same email.", emails.AdviceUnlink, others...)
	}
	return user, nil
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
	linked, err := a.linkAccount(ctx, current, p, who.id, nil)
	if _, no := errors.AsType[*refusal](err); no { // signed out a moment ago
		return expired
	}
	if err == nil && !linked {
		return alreadyLinked
	}
	return err
}

// linkAccount returns false when this one is someone else's, or when the account has another one there. first is
// what must happen with it, and may be nil.
func (a *Auth) linkAccount(ctx context.Context, who *signedIn, p *provider, providerUserID string, first func(context.Context, *sql.Tx) error) (linked bool, err error) {
	var user *userRow
	added := false
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, who); err != nil {
			return err
		}
		if first != nil {
			if err := first(ctx, tx); err != nil {
				return err
			}
		}
		if added, err = addIdentity(ctx, tx, p, providerUserID, user.id); err != nil || added {
			return err
		}
		owner, err := identityOwner(ctx, tx, p, providerUserID)
		linked = owner == user.id
		return err
	})
	if err != nil {
		return false, err
	}
	if added {
		a.mailNotice(user, p.Name+" was linked to your account.", emails.AdviceUnlink)
	}
	return added || linked, nil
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
	if isApp(r) {
		return badRequest()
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
