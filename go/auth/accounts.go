package auth

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"authism/auth/emails"
)

// byPassword takes the place of a provider's id. No provider may ever be called that.
const byPassword = "password"

// account is one way in, a row of auth_account: a password, or who someone is at a provider.
type account struct{ provider, id string }

// accountsOf returns what a user can sign in with: the password first, then the providers by their ids.
func accountsOf(ctx context.Context, q queryer, userID string) ([]account, error) {
	rows, err := q.QueryContext(ctx, `
		SELECT provider, provider_user_id FROM auth_account WHERE user_id = $1
		ORDER BY CASE WHEN provider = $2 THEN 0 ELSE 1 END, provider`, userID, byPassword)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var found []account
	for rows.Next() {
		var one account
		if err := rows.Scan(&one.provider, &one.id); err != nil {
			return nil, err
		}
		found = append(found, one)
	}
	return found, rows.Err()
}

// findPassword asks one question, whether or not there is an account: a second one would take time that
// tells. Without an account or a password, both are "".
func findPassword(ctx context.Context, q queryer, email string) (userID, hash string, err error) {
	err = q.QueryRowContext(ctx, `
		SELECT auth_account.user_id, auth_account.password_hash
		FROM auth_account JOIN auth_user ON auth_user.id = auth_account.user_id
		WHERE auth_user.email = $1 AND auth_account.provider = $2`, email, byPassword).Scan(&userID, &hash)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", nil
	}
	return userID, hash, err
}

// setPassword makes the first one, or takes the place of the one there is. It is keyed by the user's id,
// so another email changes nothing.
func setPassword(ctx context.Context, tx *sql.Tx, userID, hash string) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO auth_account (provider, provider_user_id, user_id, password_hash, created_at)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (provider, provider_user_id) DO UPDATE SET password_hash = excluded.password_hash`,
		byPassword, userID, userID, hash, now())
	return err
}

// takeBack is for the first proof from the inbox of an account that nobody proved, or that only a provider
// did. Whoever used it before may have been someone else, such as an earlier holder of the address: what
// opens it goes, and no provider links itself again. The provider that this browser came in with is this
// person's own. It returns what went.
func (a *Auth) takeBack(ctx context.Context, tx *sql.Tx, r *http.Request, user *userRow) (gone []string, err error) {
	own, err := a.cameWith(ctx, tx, r, user.id)
	if err != nil {
		return nil, err
	}
	all, err := accountsOf(ctx, tx, user.id)
	if err != nil {
		return nil, err
	}
	query := "UPDATE auth_user SET email_confirmed_at = $1, from_mail = 1 WHERE id = $2"
	for _, one := range all {
		if one.provider == own {
			continue
		}
		gone = append(gone, one.provider)
		if one.provider != byPassword {
			query = "UPDATE auth_user SET email_confirmed_at = $1, from_mail = 1, auto_link = 0 WHERE id = $2"
		}
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM auth_account WHERE user_id = $1 AND provider <> $2", user.id, own); err != nil {
		return nil, err
	}
	proven := now()
	user.confirmedAt, user.fromMail = &proven, 1
	_, err = tx.ExecContext(ctx, query, proven, user.id)
	return gone, err
}

// opens is false for a provider that is off, or at another server than the one that is set now.
func (a *Auth) opens(one account) bool {
	if one.provider == byPassword {
		return true
	}
	p, _ := a.provider(one.provider)
	return p != nil && p.opens(one.id)
}

// waysIn names, for a mail, what opens this account now, except one.
func (a *Auth) waysIn(ctx context.Context, tx *sql.Tx, userID, except string) ([]string, error) {
	all, err := accountsOf(ctx, tx, userID)
	names := []string{}
	for _, one := range all {
		if one.provider == except || !a.opens(one) {
			continue
		}
		if one.provider == byPassword {
			names = append(names, emails.Password)
		} else {
			names = append(names, a.nameOf(one.provider))
		}
	}
	return names, err
}
