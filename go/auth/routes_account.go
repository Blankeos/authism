package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"

	"authism/auth/emails"
)

func (a *Auth) getSession(w http.ResponseWriter, r *http.Request) error {
	who, err := a.current(w, r)
	if err != nil {
		return err
	}
	if who == nil {
		return answerJSON(w, 200, map[string]any{"user": nil, "session": nil})
	}
	user, err := a.show(r.Context(), who.user)
	if err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]any{"user": user, "session": who.session})
}

func (a *Auth) postSignOut(w http.ResponseWriter, r *http.Request) error {
	if token := readCookie(r, a.sessionCookie()); token != "" {
		if err := endSession(r.Context(), a.db, token); err != nil {
			return err
		}
	}
	a.clearSession(w)
	return answerOK(w)
}

func (a *Auth) getSessions(w http.ResponseWriter, r *http.Request) error {
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	rows, err := a.db.QueryContext(r.Context(), "SELECT "+sessionColumns+
		" FROM auth_session WHERE user_id = $1 AND expires_at > $2 ORDER BY created_at DESC, id", who.user.id, now())
	if err != nil {
		return err
	}
	defer rows.Close()
	sessions := []*Session{}
	for rows.Next() {
		var s Session
		if err := rows.Scan(s.into()...); err != nil {
			return err
		}
		s.Current = s.ID == who.session.ID
		sessions = append(sessions, &s)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return answerJSON(w, 200, map[string]any{"sessions": sessions})
}

func (a *Auth) deleteSessions(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := hold(ctx, tx, who); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM auth_session WHERE user_id = $1", who.user.id)
		return err
	})
	if err != nil {
		return err
	}
	a.clearSession(w)
	return answerOK(w)
}

func (a *Auth) deleteSession(w http.ResponseWriter, r *http.Request) error {
	ctx, id := r.Context(), r.PathValue("id")
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	if !isPrintable(id) {
		return notFound()
	}
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := hold(ctx, tx, who); err != nil {
			return err
		}
		done, err := tx.ExecContext(ctx, "DELETE FROM auth_session WHERE id = $1 AND user_id = $2", id, who.user.id)
		if err != nil {
			return err
		}
		n, err := done.RowsAffected()
		if err == nil && n == 0 {
			return notFound()
		}
		return err
	})
	if err != nil {
		return err
	}
	if id == who.session.ID {
		a.clearSession(w)
	}
	return answerOK(w)
}

func (a *Auth) postPassword(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	var body struct {
		Password *string `json:"password"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Password)); err != nil {
		return err
	}
	who, err := a.needFreshUser(w, r)
	if err != nil {
		return err
	}
	if who.user.email == "" {
		return noEmail()
	}
	if a.mustConfirm(who.user) {
		// A new session here would keep an unproven account open for good.
		if err := a.askToConfirm(ctx, networkOf(a.addressOf(r)), who.user); err != nil {
			return err
		}
		return confirmFirst()
	}
	if a.common.isWeak(*body.Password, who.user.email) {
		return weakPassword()
	}
	hash, err := a.hasher.hash(ctx, *body.Password)
	if err != nil {
		return err
	}

	var user *userRow
	var made *newSession
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, who); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE auth_user SET password_hash = $1 WHERE id = $2", hash, user.id); err != nil {
			return err
		}
		if err := endEverything(ctx, tx, user, ""); err != nil {
			return err
		}
		made, err = a.makeSession(ctx, tx, r, user.id)
		return err
	})
	if err != nil {
		return err
	}
	what := "Your password was changed."
	if user.passwordHash == nil {
		what = "A password was added to your account."
	}
	user.passwordHash = &hash
	a.mailNotice(user, what, emails.AdviceReset)
	return a.answerSignedIn(w, r, user, made)
}

func (a *Auth) postEmail(w http.ResponseWriter, r *http.Request) error {
	if !a.settings.hasMail() {
		return methodOff()
	}
	email, err := readEmailField(r)
	var no *refusal
	if errors.As(err, &no) && no.code == "invalid_request" {
		return err
	}
	who, whoErr := a.needFreshUser(w, r)
	if err := errors.Join(whoErr, err); err != nil {
		return err
	}
	if err := a.countMail(r.Context(), networkOf(a.addressOf(r)), changeEmail, email); err != nil {
		return err
	}
	return answerFirst(w, func() { a.mailChangeEmail(email, who.user.id) })
}

func (a *Auth) postEmailFinish(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	token, err := readTokenField(r)
	if err != nil {
		return err
	}
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	link, err := a.findLinkFor(ctx, changeEmail, token)
	if err != nil {
		return err
	}
	// A mistyped address: whoever got the mail can't take the account with it.
	if link.userID == nil || *link.userID != who.user.id {
		return invalidToken()
	}

	var old, user *userRow
	var made *newSession
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if old, err = hold(ctx, tx, who); err != nil {
			return err
		}
		if err := useLink(ctx, tx, changeEmail, token); err != nil {
			return err
		}
		fromMail := old.fromMail
		if old.email == "" {
			fromMail = 1 // nobody else ever held the first address of an account
		}
		user, err = scanUser(tx.QueryRowContext(ctx, `
			UPDATE auth_user SET email = $1, email_confirmed_at = $2, from_mail = $3 WHERE id = $4
			RETURNING `+userColumns, link.email, now(), fromMail, old.id))
		if isTaken(err) {
			return emailTaken()
		}
		if err != nil {
			return err
		}
		if err := endEverything(ctx, tx, user, ""); err != nil {
			return err
		}
		made, err = a.makeSession(ctx, tx, r, user.id)
		return err
	})
	if err != nil {
		return err
	}
	a.mailNotice(old, "The email address of your account was changed.", emails.AdviceContact)
	return a.answerSignedIn(w, r, user, made)
}

func (a *Auth) deleteUser(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	who, err := a.needFreshUser(w, r)
	if err != nil {
		return err
	}
	var user *userRow
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, who); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM auth_user WHERE id = $1", user.id)
		return err
	})
	if err != nil {
		return err
	}
	a.mailNotice(user, "Your account was deleted.", emails.AdviceContact)
	a.clearSession(w)
	return answerOK(w)
}

func (a *Auth) deleteIdentity(w http.ResponseWriter, r *http.Request) error {
	ctx, name := r.Context(), r.PathValue("provider")
	if _, known := a.provider(name); !known {
		return notFound()
	}
	who, err := a.needFreshUser(w, r)
	if err != nil {
		return err
	}
	var user *userRow
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, who); err != nil {
			return err
		}
		linked, err := linkedProviders(ctx, tx, user.id)
		if err != nil {
			return err
		}
		if !slices.Contains(linked, name) {
			return notFound()
		}
		if user.passwordHash == nil && !a.anotherWayIn(linked, name) {
			return &refusal{status: 409, code: "last_way_in", message: "This is your only way to sign in. Set a password first."}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM auth_identity WHERE user_id = $1 AND provider = $2", user.id, name); err != nil {
			return err
		}
		// Whoever linked it may still be signed in, and would link it again. Or it would link itself.
		if _, err := tx.ExecContext(ctx, "UPDATE auth_user SET auto_link = 0 WHERE id = $1", user.id); err != nil {
			return err
		}
		return endEverything(ctx, tx, user, who.session.ID)
	})
	if err != nil {
		return err
	}
	a.mailNotice(user, a.nameOf(name)+" was unlinked from your account.", emails.AdviceReset)
	return answerOK(w)
}

// anotherWayIn looks for a linked provider that also works here now.
func (a *Auth) anotherWayIn(linked []string, except string) bool {
	return slices.ContainsFunc(linked, func(name string) bool {
		p, _ := a.provider(name)
		return name != except && p != nil
	})
}
