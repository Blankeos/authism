package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strings"

	"authism/auth/emails"
)

func (a *Auth) getMethods(w http.ResponseWriter, r *http.Request) error {
	type method struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	providers := []method{}
	for _, p := range a.settings.providers {
		providers = append(providers, method{p.id, p.Name})
	}
	return answerJSON(w, 200, map[string]any{
		"confirm_email": a.settings.MustConfirm(), "mail": a.settings.hasMail(), "code": a.settings.codeKey != nil,
		"organizations": a.settings.organizations, "providers": providers,
	})
}

func (a *Auth) postSignUp(w http.ResponseWriter, r *http.Request) error {
	if !a.settings.MustConfirm() {
		return a.signUpNow(w, r)
	}
	email, err := readEmailField(r)
	if err != nil {
		return err
	}
	if err := a.countAsker(r.Context(), networkOf(a.addressOf(r))); err != nil {
		return err
	}
	return answerFirst(w, done, func() { a.mailSignUp(email) })
}

func readEmailField(r *http.Request) (string, error) {
	var body struct {
		Email *string `json:"email"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Email)); err != nil {
		return "", err
	}
	email, ok := readEmail(*body.Email)
	if !ok {
		return "", invalidEmail()
	}
	return email, nil
}

// answerFirst sends the whole answer before the work starts, so it can't tell anything about it.
func answerFirst(w http.ResponseWriter, answer any, then func()) error {
	if err := answerJSON(w, 200, answer); err != nil {
		return err
	}
	http.NewResponseController(w).Flush()
	then()
	return nil
}

// signUpNow makes an account without a proven address: AUTH_CONFIRM_EMAIL=off.
func (a *Auth) signUpNow(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var body struct {
		Email    *string `json:"email"`
		Password *string `json:"password"`
		Name     *string `json:"name"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Email, body.Password), noNUL(body.Name)); err != nil {
		return err
	}
	email, ok := readEmail(*body.Email)
	if !ok {
		return invalidEmail()
	}
	if a.common.isWeak(*body.Password, email) {
		return weakPassword()
	}
	name, err := readName(body.Name)
	if err != nil {
		return err
	}
	if err := a.countSignUp(ctx, networkOf(a.addressOf(r))); err != nil {
		return err
	}
	hash, err := a.hasher.hash(ctx, *body.Password)
	if err != nil {
		return err
	}

	var user *userRow
	var made *newSession
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = addUser(ctx, tx, userRow{email: email, name: name}); err != nil {
			return err
		}
		if user == nil {
			return emailTaken()
		}
		if err := setPassword(ctx, tx, user.id, hash); err != nil {
			return err
		}
		made, err = a.makeSession(ctx, tx, r, user.id, nil)
		return err
	})
	if err != nil {
		return err
	}
	return a.answerSignedIn(w, r, user, made)
}

func (a *Auth) postSignUpFinish(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var body struct {
		Token    *string `json:"token"`
		Password *string `json:"password"`
		Name     *string `json:"name"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Token, body.Password), noNUL(body.Name)); err != nil {
		return err
	}
	link, err := a.findLinkFor(ctx, signUp, *body.Token)
	if err != nil {
		return err
	}
	if a.common.isWeak(*body.Password, link.email) {
		return weakPassword()
	}
	name, err := readName(body.Name)
	if err != nil {
		return err
	}
	if err := a.countPassword(ctx, hashSecret(*body.Token)); err != nil {
		return err
	}
	hash, err := a.hasher.hash(ctx, *body.Password)
	if err != nil {
		return err
	}

	var user *userRow
	var made *newSession
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		// The user first: its unique email makes two links for one address wait here, before
		// either holds a link the other needs.
		confirmed := now()
		if user, err = addUser(ctx, tx, userRow{email: link.email, confirmedAt: &confirmed, fromMail: 1, name: name}); err != nil {
			return err
		}
		if user == nil {
			return emailTaken()
		}
		if err := useLink(ctx, tx, signUp, *body.Token); err != nil {
			return err
		}
		if err := endSignUps(ctx, tx, link.email); err != nil {
			return err
		}
		if err := setPassword(ctx, tx, user.id, hash); err != nil {
			return err
		}
		made, err = a.makeSession(ctx, tx, r, user.id, nil)
		return err
	})
	if err != nil {
		return err
	}
	return a.answerSignedIn(w, r, user, made)
}

func (a *Auth) postSignIn(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var body struct {
		Email    *string `json:"email"`
		Password *string `json:"password"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Email, body.Password)); err != nil {
		return err
	}
	email, _ := readEmail(*body.Email) // "" has no account, and takes as long
	network := networkOf(a.addressOf(r))
	if err := a.countSignIn(ctx, network, email); err != nil {
		return err
	}

	// Twice, because another sign-in may store a new hash of the same password in between.
	var user *userRow
	var made *newSession
	var err error
	for range 2 {
		if user, made, err = a.tryPassword(ctx, r, email, *body.Password); err != nil || user != nil {
			break
		}
	}
	if err != nil {
		return err
	}
	if user == nil { // the hash changed both times
		return wrongPassword()
	}
	a.forgiveSignIn(ctx, network, email)
	if made == nil {
		if err := a.askToConfirm(ctx, network, user); err != nil {
			return err
		}
		return a.confirmFirst()
	}
	return a.answerSignedIn(w, r, user, made)
}

// tryPassword returns no user when the hash changed while it was being checked, and no session
// when the account must confirm its address first.
func (a *Auth) tryPassword(ctx context.Context, r *http.Request, email, password string) (*userRow, *newSession, error) {
	userID, stored, err := findPassword(ctx, a.db, email)
	if err != nil {
		return nil, nil, err
	}
	right, err := a.hasher.verify(ctx, stored, password)
	if err != nil {
		return nil, nil, err
	}
	if !right {
		return nil, nil, wrongPassword()
	}
	next := stored
	if isOutdated(next) {
		if next, err = a.hasher.hash(ctx, password); err != nil {
			return nil, nil, err
		}
	}

	var user *userRow
	var made *newSession
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		found, err := touchUser(ctx, tx, userID)
		if err != nil || found == nil {
			return err
		}
		// Only while the hash is still the one just checked: a reset may have come in between.
		done, err := tx.ExecContext(ctx, `
			UPDATE auth_account SET password_hash = $1 WHERE user_id = $2 AND provider = $3 AND password_hash = $4`,
			next, userID, byPassword, stored)
		if err != nil {
			return err
		}
		if n, err := done.RowsAffected(); err != nil || n == 0 {
			return err
		}
		user = found
		if a.mustConfirm(user) {
			return nil
		}
		made, err = a.makeSession(ctx, tx, r, user.id, nil)
		return err
	})
	return user, made, err
}

// mustConfirm is true for an account from before confirmation was turned on. One without an email has
// nothing to confirm.
func (a *Auth) mustConfirm(user *userRow) bool {
	return a.settings.MustConfirm() && user.isUnproven()
}

// isUnproven is true for an address that someone typed and nobody proved.
func (u *userRow) isUnproven() bool { return u.email != "" && u.confirmedAt == nil }

// mustShowInbox is true while only a provider proved the address. An earlier holder of it may have come
// first, so a password and another email wait for the inbox: with either they would keep the account.
func (u *userRow) mustShowInbox() bool {
	return u.email != "" && u.confirmedAt != nil && u.fromMail == 0
}

func (a *Auth) postReset(w http.ResponseWriter, r *http.Request) error {
	if !a.settings.hasMail() {
		return methodOff()
	}
	email, err := readEmailField(r)
	if err != nil {
		return err
	}
	if err := a.countAsker(r.Context(), networkOf(a.addressOf(r))); err != nil {
		return err
	}
	return answerFirst(w, done, func() { a.mailReset(email) })
}

func (a *Auth) postResetFinish(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var body struct {
		Token    *string `json:"token"`
		Password *string `json:"password"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Token, body.Password)); err != nil {
		return err
	}
	link, err := a.findLinkFor(ctx, resetPassword, *body.Token)
	if err != nil {
		return err
	}
	if a.common.isWeak(*body.Password, link.email) {
		return weakPassword()
	}
	if err := a.countPassword(ctx, hashSecret(*body.Token)); err != nil {
		return err
	}
	hash, err := a.hasher.hash(ctx, *body.Password)
	if err != nil {
		return err
	}

	var user *userRow
	var linked, gone []string
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		// Once more, now that nobody else can change the account.
		user, err = scanUser(tx.QueryRowContext(ctx,
			"UPDATE auth_user SET updated_at = $3 WHERE "+opensWith+" RETURNING "+userColumns, link.email, link.userID, now()))
		if err != nil {
			return err
		}
		if user == nil {
			return invalidToken()
		}
		if err := useLink(ctx, tx, resetPassword, *body.Token); err != nil {
			return err
		}
		if user.fromMail == 0 {
			if gone, err = a.takeBack(ctx, tx, r, user); err != nil {
				return err
			}
		}
		if err := setPassword(ctx, tx, user.id, hash); err != nil {
			return err
		}
		if err := a.endEverything(ctx, tx, user.id, ""); err != nil {
			return err
		}
		// The codes to this address too. Not the links to one that the account has left: they are for whoever
		// has that inbox.
		_, err = tx.ExecContext(ctx, "DELETE FROM auth_token WHERE email = $1 AND (user_id = $2 OR purpose = $3)", link.email, user.id, signInCode)
		if err != nil {
			return err
		}
		linked, err = a.waysIn(ctx, tx, user.id, byPassword)
		return err
	})
	if err != nil {
		return err
	}
	what := "Your password was changed."
	unlinked := slices.DeleteFunc(gone, func(one string) bool { return one == byPassword })
	if len(unlinked) > 0 {
		what = "Your password was changed, and " + strings.Join(a.namesOf(unlinked), " and ") + " unlinked."
	}
	a.mailNotice(user, what, emails.AdviceReset, linked...)
	a.forgiveReset(ctx, networkOf(a.addressOf(r)), user.email)
	return answerOK(w) // the cookie stays: it may be another account's
}

func (a *Auth) namesOf(ids []string) []string {
	names := []string{}
	for _, id := range ids {
		names = append(names, a.nameOf(id))
	}
	return names
}

func (a *Auth) postLink(w http.ResponseWriter, r *http.Request) error {
	token, err := readTokenField(r)
	if err != nil {
		return err
	}
	link, err := a.findLink(r.Context(), token)
	if err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]string{"purpose": link.purpose, "email": link.email})
}

func readTokenField(r *http.Request) (string, error) {
	var body struct {
		Token *string `json:"token"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Token)); err != nil {
		return "", err
	}
	return *body.Token, nil
}
