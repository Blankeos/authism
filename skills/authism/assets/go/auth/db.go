package auth

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

func now() int64 { return time.Now().Unix() }

// queryer is a *sql.DB or a *sql.Tx. The same SQL runs on PostgreSQL and SQLite.
type queryer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// inTx finishes what it starts, also when the browser leaves: a commit cut off halfway could change
// a password while we think it failed, and tell nobody.
func (a *Auth) inTx(ctx context.Context, work func(ctx context.Context, tx *sql.Tx) error) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback() // does nothing after a commit
	if err := work(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

// afterwards is for what follows a change that is saved: trouble here is logged, and undoes nothing.
func (a *Auth) afterwards(ctx context.Context, trouble string, work func(ctx context.Context) error) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	report(trouble, work(ctx))
}

type userRow struct {
	id           string
	email        string // "" for none
	confirmedAt  *int64 // when it was proven
	fromMail     int64  // 1 once a mailed link made the account, or took it back
	name         *string
	picture      *string
	passwordHash *string
	createdAt    int64
}

const userColumns = "id, COALESCE(email, ''), email_confirmed_at, from_mail, name, picture, password_hash, created_at"

// scanUser returns nil without an error when there is no such row.
func scanUser(row *sql.Row) (*userRow, error) {
	var u userRow
	err := row.Scan(&u.id, &u.email, &u.confirmedAt, &u.fromMail, &u.name, &u.picture, &u.passwordHash, &u.createdAt)
	return orNone(&u, err)
}

func orNone[T any](value *T, err error) (*T, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return value, nil
}

func findUser(ctx context.Context, q queryer, email string) (*userRow, error) {
	return scanUser(q.QueryRowContext(ctx, "SELECT "+userColumns+" FROM auth_user WHERE email = $1", email))
}

// addUser returns nil when the address has an account. Two at once: the unique key decides.
func addUser(ctx context.Context, tx *sql.Tx, u userRow) (*userRow, error) {
	return scanUser(tx.QueryRowContext(ctx, `
		INSERT INTO auth_user (id, email, email_confirmed_at, from_mail, name, picture, password_hash, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
		ON CONFLICT (email) DO NOTHING
		RETURNING `+userColumns, newID(), orNull(u.email), u.confirmedAt, u.fromMail, u.name, u.picture, u.passwordHash, now()))
}

func orNull(text string) *string {
	if text == "" {
		return nil
	}
	return &text
}

// touchUser is how every transaction starts that makes or ends a user's sessions, or changes how
// they get in: it makes them wait for each other.
func touchUser(ctx context.Context, tx *sql.Tx, id string) (*userRow, error) {
	return scanUser(tx.QueryRowContext(ctx,
		"UPDATE auth_user SET updated_at = $1 WHERE id = $2 RETURNING "+userColumns, now(), id))
}

type identity struct{ provider, id string }

func identitiesOf(ctx context.Context, q queryer, userID string) ([]identity, error) {
	rows, err := q.QueryContext(ctx, "SELECT provider, provider_user_id FROM auth_identity WHERE user_id = $1 ORDER BY provider", userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var found []identity
	for rows.Next() {
		var one identity
		if err := rows.Scan(&one.provider, &one.id); err != nil {
			return nil, err
		}
		found = append(found, one)
	}
	return found, rows.Err()
}

func linkedProviders(ctx context.Context, q queryer, userID string) ([]string, error) {
	identities, err := identitiesOf(ctx, q, userID)
	names := []string{}
	for _, one := range identities {
		names = append(names, one.provider)
	}
	return names, err
}

// isTaken recognises a unique key that was violated, without importing a driver.
func isTaken(err error) bool {
	var postgres interface{ SQLState() string }
	if errors.As(err, &postgres) {
		return postgres.SQLState() == "23505"
	}
	var sqlite interface{ Code() int }
	return errors.As(err, &sqlite) && sqlite.Code() == 2067 // SQLITE_CONSTRAINT_UNIQUE
}

// cleanUp deletes what has expired. Reading always checks the time itself, so this only saves space.
func (a *Auth) cleanUp(ctx context.Context) error {
	for _, query := range []string{
		"DELETE FROM auth_session WHERE expires_at <= $1",
		"DELETE FROM auth_token WHERE expires_at <= $1",
		"DELETE FROM auth_flow WHERE expires_at <= $1",
		"DELETE FROM auth_limit WHERE resets_at <= $1",
	} {
		if _, err := a.db.ExecContext(ctx, query, now()); err != nil {
			return err
		}
	}
	return nil
}
