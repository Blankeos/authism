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
func makeLink(ctx context.Context, q queryer, purpose, email string, userID *string) (string, error) {
	lasts := int64(hour)
	if purpose == signUp {
		lasts = day
	}
	token, time := newSecret(), now()
	_, err := q.ExecContext(ctx, `
		INSERT INTO auth_token (token_hash, purpose, email, user_id, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6)`, hashSecret(token), purpose, email, userID, time, time+lasts)
	return token, err
}

// makeCountedLink returns "" when this inbox got enough of them. The count and the link are saved
// together or not at all: a count without its link would shut the owner out. When the account is deleted
// meanwhile, the link belongs to the address alone, like the ones that were there before.
func (a *Auth) makeCountedLink(ctx context.Context, purpose, email string, userID *string) (token string, err error) {
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if userID != nil {
			user, err := touchUser(ctx, tx, *userID)
			if err != nil {
				return err
			}
			if user == nil {
				userID = nil
			}
		}
		room, err := hasRoom(ctx, tx, purpose, email)
		if err != nil || !room {
			return err
		}
		token, err = makeLink(ctx, tx, purpose, email, userID)
		return err
	})
	if err != nil {
		return "", err
	}
	return token, nil
}

// findLink looks at a link without using it up, and says at once when a reset link opens nothing any more.
// Only at links: the codes in the same table are none.
func (a *Auth) findLink(ctx context.Context, token string) (*link, error) {
	l, err := scanLink(a.db.QueryRowContext(ctx, `
		SELECT purpose, email, user_id FROM auth_token
		WHERE token_hash = $1 AND purpose IN ($2, $3, $4) AND expires_at > $5`,
		hashSecret(token), signUp, resetPassword, changeEmail, now()))
	if err != nil || l.purpose != resetPassword {
		return l, err
	}
	user, err := scanUser(a.db.QueryRowContext(ctx, "SELECT "+userColumns+" FROM auth_user WHERE "+opensWith, l.email, l.userID))
	if err == nil && user == nil {
		return nil, invalidToken()
	}
	return l, err
}

// opensWith is the account that a reset link opens. The address must still be the account's: a link to an
// old inbox opens nothing. While nobody has shown that inbox, any account that has it will do: whoever took
// the address may have deleted the one the link was made for, and made another.
const opensWith = "email = $1 AND (id = $2 OR from_mail = 0)"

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

// endSignUps ends the other links to an address that has an account now.
func endSignUps(ctx context.Context, tx *sql.Tx, email string) error {
	_, err := tx.ExecContext(ctx, "DELETE FROM auth_token WHERE purpose = $1 AND email = $2", signUp, email)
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
