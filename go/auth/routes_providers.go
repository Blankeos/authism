package auth

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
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
	emailNotVerified failed = "email_not_verified"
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
	if err := a.countStart(ctx, networkOf(a.addressOf(r))); err != nil {
		return err
	}
	var userID *string
	if body.Link != nil && *body.Link {
		who, err := a.needFreshUser(w, r)
		if err != nil {
			return err
		}
		userID = &who.user.id
	}

	state, verifier, nonce, browser := newSecret(), newSecret(), newSecret(), newSecret()
	_, err := a.db.ExecContext(ctx, `
		INSERT INTO auth_flow (state_hash, browser_hash, provider, verifier, nonce, return_to, user_id, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		hashSecret(state), hashSecret(browser), p.name, verifier, nonce, returnTo, userID, now()+10*minute)
	if err != nil {
		return err
	}
	a.setCookie(w, a.flowCookie(), browser, 10*minute)
	return answerJSON(w, 200, map[string]string{"url": a.goTo(p, state, verifier, nonce)})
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
	p, _ := a.provider(r.PathValue("provider"))
	if p == nil {
		return notFound()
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
			log.Printf("auth: %s sign-in failed: %v", p.name, err)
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
	kept := ""
	for part := range strings.SplitSeq(query, "&") {
		if name, _, _ := strings.Cut(part, "="); part != "" && name != "error" {
			kept += part + "&"
		}
	}
	path += "?" + kept + "error=" + string(code)
	if hasFragment {
		path += "#" + fragment
	}
	return path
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
		RETURNING verifier, nonce, return_to, user_id`, hashSecret(state), hashSecret(browser), p.name, now()).
		Scan(&f.verifier, &f.nonce, &f.returnTo, &f.userID))
	if err == nil && found == nil {
		return nil, expired
	}
	return found, err
}

func (a *Auth) finishVisit(w http.ResponseWriter, r *http.Request, p *provider, visit *flow) error {
	ctx, query := r.Context(), r.URL.Query()
	if query.Has("error") {
		if query.Get("error") == "access_denied" {
			return cancelled
		}
		return wentWrong
	}
	if query.Get("code") == "" {
		return wentWrong
	}
	who, err := a.ask(ctx, p, query.Get("code"), visit.verifier, visit.nonce)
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
	a.sendSession(w, made)
	return nil
}

func identityOwner(ctx context.Context, tx *sql.Tx, p *provider, who *person) (string, error) {
	var id string
	err := tx.QueryRowContext(ctx,
		"SELECT user_id FROM auth_identity WHERE provider = $1 AND provider_user_id = $2", p.name, who.id).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// addIdentity returns false when this identity, or this user's place for this provider, is taken.
func addIdentity(ctx context.Context, tx *sql.Tx, p *provider, who *person, userID string) (bool, error) {
	done, err := tx.ExecContext(ctx, `
		INSERT INTO auth_identity (provider, provider_user_id, user_id, created_at) VALUES ($1, $2, $3, $4)
		ON CONFLICT DO NOTHING`, p.name, who.id, userID, now())
	if err != nil {
		return false, err
	}
	n, err := done.RowsAffected()
	return n == 1, err
}

// comeIn knows people by the provider's permanent id, never by email: a matching address proves
// nothing about who owns the account. No session comes back when the account must confirm first.
func (a *Auth) comeIn(ctx context.Context, r *http.Request, p *provider, who *person) (user *userRow, made *newSession, err error) {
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
			if who.email == "" {
				return emailNotVerified
			}
			// Also when nobody proved that account's address: joining it would let whoever made it stay in.
			confirmed := now()
			if user, err = addUser(ctx, tx, who.email, &confirmed, who.name, nil); err != nil {
				return err
			}
			if user == nil {
				return accountExists
			}
			added, err := addIdentity(ctx, tx, p, who, user.id)
			if err != nil {
				return err
			}
			if !added {
				return accountExists
			}
		}
		made, err = a.makeSession(ctx, tx, r, user.id)
		return err
	})
	return user, made, err
}

func (a *Auth) linkTo(w http.ResponseWriter, r *http.Request, p *provider, who *person, userID string) error {
	ctx := r.Context()
	person, err := a.current(w, r)
	if err != nil {
		return err
	}
	if person == nil || person.user.id != userID {
		return expired
	}
	var user *userRow
	added := false
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, person); err != nil {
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
		a.mailNotice(user, p.label+" was linked to your account.", emails.AdviceUnlink)
	}
	return nil
}
