package auth

import (
	"context"
	"database/sql"
)

const (
	signUp        = "sign_up"
	resetPassword = "reset_password"
	changeEmail   = "change_email"
)

type link struct {
	purpose, email string
	userID         *string
}

// makeLink stores a token's hash and returns the token, for a mail only.
func (a *Auth) makeLink(ctx context.Context, purpose, email string, userID *string) (string, error) {
	lasts := int64(hour)
	if purpose == signUp {
		lasts = day
	}
	token, time := newSecret(), now()
	_, err := a.db.ExecContext(ctx, `
		INSERT INTO auth_token (token_hash, purpose, email, user_id, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)`, hashSecret(token), purpose, email, userID, time, time+lasts)
	return token, err
}

// findLink looks at a link without using it up.
func (a *Auth) findLink(ctx context.Context, token string) (*link, error) {
	return scanLink(a.db.QueryRowContext(ctx,
		"SELECT purpose, email, user_id FROM auth_token WHERE token_hash = $1 AND expires_at > $2", hashSecret(token), now()))
}

func (a *Auth) findLinkFor(ctx context.Context, purpose, token string) (*link, error) {
	l, err := a.findLink(ctx, token)
	if err == nil && l.purpose != purpose {
		return nil, invalidToken()
	}
	return l, err
}

// useLink uses it up: of two requests at once, one gets the row.
func useLink(ctx context.Context, tx *sql.Tx, purpose, token string) error {
	_, err := scanLink(tx.QueryRowContext(ctx, `
		DELETE FROM auth_token WHERE token_hash = $1 AND purpose = $2 AND expires_at > $3
		RETURNING purpose, email, user_id`, hashSecret(token), purpose, now()))
	return err
}

func scanLink(row *sql.Row) (*link, error) {
	var l link
	found, err := orNone(&l, row.Scan(&l.purpose, &l.email, &l.userID))
	if err == nil && found == nil {
		return nil, invalidToken()
	}
	return found, err
}
