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
	// A blocked address must not write a row for every email it tries.
	if err := look(ctx, a.db, "sign_in_address:"+network, 100); err != nil {
		return err
	}
	if email != "" {
		if err := count(ctx, a.db, signInKey(network, email), 5, 15*minute); err != nil {
			return err
		}
	}
	if err := count(ctx, a.db, "sign_in_address:"+network, 100, 15*minute); err != nil {
		return err
	}
	if email != "" {
		return count(ctx, a.db, "sign_in_email:"+email, 100, day)
	}
	return nil
}

func signInKey(network, email string) string { return "sign_in:" + email + ":" + network }

// forgiveSignIn follows a correct password. It clears this address only: otherwise the owner's
// sign-ins would hand a guesser a new hundred each time.
func (a *Auth) forgiveSignIn(ctx context.Context, network, email string) {
	a.forgive(ctx, signInKey(network, email))
}

// forgiveReset also clears the reset mails: their links are gone with it.
func (a *Auth) forgiveReset(ctx context.Context, network, email string) {
	a.forgive(ctx, signInKey(network, email), "sign_in_email:"+email, "mail:"+resetPassword+":"+email)
}

func (a *Auth) forgive(ctx context.Context, keys ...string) {
	a.afterwards(ctx, "a limit was not cleared", func(ctx context.Context) error {
		for _, key := range keys {
			if _, err := a.db.ExecContext(ctx, "DELETE FROM auth_limit WHERE key = $1", key); err != nil {
				return err
			}
		}
		return nil
	})
}

// countCode is said openly: every address gets a code, so this tells nothing about an account. The first
// is by who asks, so that one stranger can't use up the owner's codes.
func (a *Auth) countCode(ctx context.Context, network, email string) error {
	if err := count(ctx, a.db, codeKey(network, email), 5, hour); err != nil {
		return err
	}
	return count(ctx, a.db, "mail:sign_in:"+email, 10, hour)
}

func codeKey(network, email string) string { return "mail:sign_in:" + email + ":" + network }

func (a *Auth) forgiveCode(ctx context.Context, network, email string) {
	a.forgive(ctx, codeKey(network, email))
}

// countTry gives each code five tries. After them it is as good as gone, and the address is still counted.
func (a *Auth) countTry(ctx context.Context, network, browser string) error {
	if err := look(ctx, a.db, "sign_in_address:"+network, 100); err != nil {
		return err
	}
	inTime, err := fits(ctx, a.db, "code:"+hashSecret(browser), 5, codeLives)
	if err != nil {
		return err
	}
	if err := count(ctx, a.db, "sign_in_address:"+network, 100, 15*minute); err != nil {
		return err
	}
	if !inTime {
		return invalidCode()
	}
	return nil
}

// countAsker is for every request that may send a mail.
func (a *Auth) countAsker(ctx context.Context, network string) error {
	return count(ctx, a.db, "mail_address:"+network, 20, hour)
}

// countChange counts for who asks: otherwise anyone could keep others from adding their address.
func (a *Auth) countChange(ctx context.Context, userID, email string) error {
	return count(ctx, a.db, "mail:"+changeEmail+":"+userID+":"+email, 5, hour)
}

// hasRoom says whether one more mail of this kind may go to this inbox. Ask only when it would really
// go out: a stranger could use up mails that nobody gets, and the owner would get no link.
func hasRoom(ctx context.Context, q queryer, kind, email string) (bool, error) {
	return fits(ctx, q, "mail:"+kind+":"+email, 5, hour)
}

// fits counts, and says whether it was still within the limit.
func fits(ctx context.Context, q queryer, key string, most, seconds int64) (bool, error) {
	err := count(ctx, q, key, most, seconds)
	if _, full := errors.AsType[*refusal](err); full {
		return false, nil
	}
	return err == nil, err
}

func (a *Auth) countSignUp(ctx context.Context, network string) error {
	return count(ctx, a.db, "sign_up_address:"+network, 20, hour)
}

// countPassword goes before every hash of a new password, which is slow on purpose. who is a user's
// id, or the hash of a link: nobody else can fill it up.
func (a *Auth) countPassword(ctx context.Context, who string) error {
	return count(ctx, a.db, "set_password:"+who, 10, hour)
}

func (a *Auth) countOrganization(ctx context.Context, userID string) error {
	return count(ctx, a.db, "organization:"+userID, 20, day)
}

// countInvitation counts by who invites, whatever organization it is for: otherwise an account is all it
// takes to fill a stranger's inbox.
func (a *Auth) countInvitation(ctx context.Context, userID, network, email string) error {
	if err := count(ctx, a.db, "mail:invitation:"+userID+":"+email, 5, hour); err != nil {
		return err
	}
	if err := count(ctx, a.db, "invite:"+userID, 50, day); err != nil {
		return err
	}
	return count(ctx, a.db, "invite_address:"+network, 100, day)
}

func (a *Auth) countStart(ctx context.Context, network string) error {
	return count(ctx, a.db, "start_address:"+network, 60, 15*minute)
}

// look refuses without writing, so that a blocked address can't keep the database busy.
func look(ctx context.Context, q queryer, key string, most int64) error {
	var resetsAt int64
	err := q.QueryRowContext(ctx, "SELECT resets_at FROM auth_limit WHERE key = $1 AND count >= $2 AND resets_at > $3",
		key, most, now()).Scan(&resetsAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return tooMany(resetsAt)
}

func count(ctx context.Context, q queryer, key string, most, seconds int64) error {
	if err := look(ctx, q, key, most); err != nil {
		return err
	}
	time := now()
	var count, resetsAt int64
	err := q.QueryRowContext(ctx, `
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
