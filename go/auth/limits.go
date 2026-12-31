package auth

import (
	"context"
	"database/sql"
	"errors"
)

const (
	minute = 60
	hour   = 60 * minute
	day    = 24 * hour
)

// Attempts are counted before the work, in one statement, so asking many times at once doesn't
// help. They count in this order and stop at the first that is full: one blocked guesser must not
// fill the wider ones.

func (a *Auth) countSignIn(ctx context.Context, network, email string) error {
	// Only a look: a blocked address must not write a row for every email it tries.
	var resetsAt int64
	err := a.db.QueryRowContext(ctx, "SELECT resets_at FROM auth_limit WHERE key = $1 AND count >= 100 AND resets_at > $2",
		"sign_in_address:"+network, now()).Scan(&resetsAt)
	if err == nil {
		return tooMany(resetsAt)
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if email != "" {
		if err := a.count(ctx, signInKey(network, email), 5, 15*minute); err != nil {
			return err
		}
	}
	if err := a.count(ctx, "sign_in_address:"+network, 100, 15*minute); err != nil {
		return err
	}
	if email != "" {
		return a.count(ctx, "sign_in_email:"+email, 100, day)
	}
	return nil
}

func signInKey(network, email string) string { return "sign_in:" + email + ":" + network }

// forgiveSignIn follows a correct password. It clears this address only: otherwise the owner's
// sign-ins would hand a guesser a new hundred each time.
func (a *Auth) forgiveSignIn(ctx context.Context, network, email string) error {
	return a.forgive(ctx, signInKey(network, email))
}

func (a *Auth) forgiveReset(ctx context.Context, network, email string) error {
	return errors.Join(a.forgive(ctx, signInKey(network, email)), a.forgive(ctx, "sign_in_email:"+email))
}

func (a *Auth) forgive(ctx context.Context, key string) error {
	_, err := a.db.ExecContext(ctx, "DELETE FROM auth_limit WHERE key = $1", key)
	return err
}

func (a *Auth) countMail(ctx context.Context, network, purpose, email string) error {
	if err := a.count(ctx, "mail_address:"+network, 20, hour); err != nil {
		return err
	}
	return a.countInbox(ctx, purpose, email)
}

func (a *Auth) countInbox(ctx context.Context, purpose, email string) error {
	return a.count(ctx, "mail:"+purpose+":"+email, 5, hour)
}

func (a *Auth) countSignUp(ctx context.Context, network string) error {
	return a.count(ctx, "sign_up_address:"+network, 20, hour)
}

func (a *Auth) countStart(ctx context.Context, network string) error {
	return a.count(ctx, "start_address:"+network, 60, 15*minute)
}

func (a *Auth) count(ctx context.Context, key string, most, seconds int64) error {
	time := now()
	var count, resetsAt int64
	err := a.db.QueryRowContext(ctx, `
		INSERT INTO auth_limit (key, count, resets_at) VALUES ($1, 1, $2)
		ON CONFLICT (key) DO UPDATE SET
			count     = CASE WHEN auth_limit.resets_at <= $3 THEN 1 ELSE auth_limit.count + 1 END,
			resets_at = CASE WHEN auth_limit.resets_at <= $3 THEN excluded.resets_at ELSE auth_limit.resets_at END
		RETURNING count, resets_at`, key, time+seconds, time).Scan(&count, &resetsAt)
	if err != nil {
		return err
	}
	if count > most {
		return tooMany(resetsAt)
	}
	return nil
}

func tooMany(resetsAt int64) error {
	return &refusal{
		status: 429, code: "too_many_requests", message: "Too many tries. Wait a little, then try again.",
		retryAfter: max(1, resetsAt-now()),
	}
}
