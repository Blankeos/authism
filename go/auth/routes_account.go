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
	if token := a.readToken(r); token != "" {
		if err := a.signOut(r.Context(), token); err != nil {
			return err
		}
	}
	a.clearSession(w, r)
	return answerOK(w)
}

func (a *Auth) signOut(ctx context.Context, token string) error {
	// Before the wait: an unlink that is under way gives this session another token, but not another id.
	var id, userID string
	err := a.db.QueryRowContext(ctx, "SELECT id, user_id FROM auth_session WHERE token_hash = $1", hashSecret(token)).Scan(&id, &userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := touchUser(ctx, tx, userID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "DELETE FROM auth_session WHERE id = $1", id)
		return err
	})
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
		if _, err := tx.ExecContext(ctx, "DELETE FROM auth_session WHERE user_id = $1", who.user.id); err != nil {
			return err
		}
		// A code on its way to an app is a session a moment from now.
		_, err := tx.ExecContext(ctx, "DELETE FROM auth_token WHERE user_id = $1 AND purpose = $2", who.user.id, appSignIn)
		return err
	})
	if err != nil {
		return err
	}
	a.clearSession(w, r)
	return answerOK(w)
}

func (a *Auth) deleteSession(w http.ResponseWriter, r *http.Request) error {
	ctx, id := r.Context(), r.PathValue("id")
	if err := needIDs(r, "id"); err != nil {
		return err
	}
	who, err := a.needUser(w, r)
	if err != nil {
		return err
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
		a.clearSession(w, r)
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
	if a.mustConfirm(who.user) || who.user.mustShowInbox() {
		// The link in that mail chooses the password. A new session here would keep an unproven account open
		// for good.
		if !a.settings.hasMail() {
			return methodOff()
		}
		if err := a.askToConfirm(ctx, networkOf(a.addressOf(r)), who.user); err != nil {
			return err
		}
		return a.confirmFirst()
	}
	if a.common.isWeak(*body.Password, who.user.email) {
		return weakPassword()
	}
	if err := a.countPassword(ctx, who.user.id); err != nil {
		return err
	}
	hash, err := a.hasher.hash(ctx, *body.Password)
	if err != nil {
		return err
	}

	var user *userRow
	var made *newSession
	what := "A password was added to your account."
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, who); err != nil {
			return err
		}
		had, err := accountsOf(ctx, tx, user.id)
		if err != nil {
			return err
		}
		if len(had) > 0 && had[0].provider == byPassword {
			what = "Your password was changed."
		}
		if err := setPassword(ctx, tx, user.id, hash); err != nil {
			return err
		}
		if err := a.endEverything(ctx, tx, user.id, ""); err != nil {
			return err
		}
		made, err = a.makeSession(ctx, tx, r, user.id, who.provider)
		return err
	})
	if err != nil {
		return err
	}
	a.mailNotice(user, what, emails.AdviceReset)
	return a.answerSignedIn(w, r, user, made)
}

func (a *Auth) postEmail(w http.ResponseWriter, r *http.Request) error {
	if !a.settings.hasMail() {
		return methodOff()
	}
	ctx, network := r.Context(), networkOf(a.addressOf(r))
	var body struct {
		Email *string `json:"email"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Email)); err != nil {
		return err
	}
	who, err := a.needFreshUser(w, r)
	if err != nil {
		return err
	}
	if who.user.mustShowInbox() {
		if err := a.askToConfirm(ctx, network, who.user); err != nil {
			return err
		}
		return a.confirmFirst()
	}
	email, ok := readEmail(*body.Email)
	if !ok {
		return invalidEmail()
	}
	if err := a.countAsker(ctx, network); err != nil {
		return err
	}
	if err := a.countChange(ctx, who.user.id, email); err != nil {
		return err
	}
	return answerFirst(w, done, func() { a.mailChangeEmail(email, who) })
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
		user, err = scanUser(tx.QueryRowContext(ctx, `
			UPDATE auth_user SET email = $1, email_confirmed_at = $2, from_mail = 1 WHERE id = $3
			RETURNING `+userColumns, link.email, now(), old.id))
		if isTaken(err) {
			return emailTaken()
		}
		if err != nil {
			return err
		}
		if err := a.endEverything(ctx, tx, user.id, ""); err != nil {
			return err
		}
		made, err = a.makeSession(ctx, tx, r, user.id, who.provider)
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
		if a.settings.organizations {
			if err := leaveAll(ctx, tx, user.id); err != nil {
				return err
			}
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM auth_user WHERE id = $1", user.id)
		return err
	})
	if err != nil {
		return err
	}
	a.mailNotice(user, "Your account was deleted.", emails.AdviceContact)
	a.clearSession(w, r)
	return answerOK(w)
}

// deleteProvider unlinks. It may be a provider that this app no longer has.
func (a *Auth) deleteProvider(w http.ResponseWriter, r *http.Request) error {
	ctx, name := r.Context(), r.PathValue("provider")
	who, err := a.needFreshUser(w, r)
	if err != nil {
		return err
	}
	var user *userRow
	var made *newSession
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = hold(ctx, tx, who); err != nil {
			return err
		}
		all, err := accountsOf(ctx, tx, user.id)
		if err != nil {
			return err
		}
		if name == byPassword || !slices.ContainsFunc(all, func(one account) bool { return one.provider == name }) {
			return notFound()
		}
		another := slices.ContainsFunc(all, func(one account) bool { return one.provider != name && a.opens(one) })
		// A code is a way in too, once the person has shown that they have the inbox.
		byCode := a.settings.codeKey != nil && user.fromMail == 1
		if !another && !byCode {
			return &refusal{status: 409, code: "last_way_in", message: "This is your only way to sign in. Set a password first."}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM auth_account WHERE user_id = $1 AND provider = $2", user.id, name); err != nil {
			return err
		}
		// No longer what opened anything: a first reset would keep another one linked in its place.
		if _, err := tx.ExecContext(ctx, "UPDATE auth_session SET provider = NULL WHERE user_id = $1 AND provider = $2", user.id, name); err != nil {
			return err
		}
		// Whoever linked it may be signed in too, even with a copy of this cookie, and would link it again.
		// Or it would link itself.
		if _, err := tx.ExecContext(ctx, "UPDATE auth_user SET auto_link = 0 WHERE id = $1", user.id); err != nil {
			return err
		}
		if err := a.endEverything(ctx, tx, user.id, who.session.ID); err != nil {
			return err
		}
		made, err = changeToken(ctx, tx, who.session)
		return err
	})
	if err != nil {
		return err
	}
	a.sendSession(w, r, made)
	a.mailNotice(user, a.nameOf(name)+" was unlinked from your account.", emails.AdviceReset)
	return answerJSON(w, 200, withToken(r, map[string]any{"ok": true}, made))
}
