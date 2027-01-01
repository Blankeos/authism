package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"unicode"

	"authism/auth/emails"
)

// Signing in with a mailed code. Eight digits can be guessed, so three things guard them: only the browser
// that asked can use one, it has five tries, and what the database keeps is made with a key.

const (
	signInCode = "sign_in"
	codeLives  = 10 * minute
)

// hashCode needs the key: whoever can read the table would otherwise find the digits by trying them all.
func (a *Auth) hashCode(browser, code string) string {
	mac := hmac.New(sha256.New, a.settings.codeKey)
	mac.Write([]byte(browser + "." + code))
	return hex.EncodeToString(mac.Sum(nil))
}

// newCode returns 8 digits, each of them equally likely.
func newCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(100_000_000))
	if err != nil {
		panic(err) // never happens: crypto/rand stops the program itself
	}
	return fmt.Sprintf("%08d", n)
}

func (a *Auth) needCodes() error {
	if a.settings.codeKey == nil {
		return methodOff()
	}
	return nil
}

func (a *Auth) postCode(w http.ResponseWriter, r *http.Request) error {
	ctx, network := r.Context(), networkOf(a.addressOf(r))
	if err := a.needCodes(); err != nil {
		return err
	}
	email, err := readEmailField(r)
	if err != nil {
		return err
	}
	if err := a.countAsker(ctx, network); err != nil {
		return err
	}
	if err := a.countCode(ctx, network, email); err != nil {
		return err
	}
	// Nobody looks up whether there is an account: every address gets a code, and the same answer.
	browser, code, time := newSecret(), newCode(), now()
	_, err = a.db.ExecContext(ctx, `
		INSERT INTO auth_token (token_hash, purpose, email, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)`,
		a.hashCode(browser, code), signInCode, email, time, time+codeLives)
	if err != nil {
		return err
	}
	answer := map[string]any{"ok": true}
	if isApp(r) {
		answer["request"] = browser
	} else {
		a.setCookie(w, a.codeCookie(), browser, codeLives)
	}
	return answerFirst(w, answer, func() { a.mailCode(email, code) })
}

func (a *Auth) postCodeFinish(w http.ResponseWriter, r *http.Request) error {
	ctx, network := r.Context(), networkOf(a.addressOf(r))
	if err := a.needCodes(); err != nil {
		return err
	}
	var body struct {
		Code    *string `json:"code"`
		Request *string `json:"request"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Code)); err != nil {
		return err
	}
	browser := readCookie(r, a.codeCookie())
	if isApp(r) {
		if err := need(body.Request); err != nil {
			return err
		}
		browser = asSecret(*body.Request)
	}
	if browser == "" {
		return invalidCode()
	}
	if err := a.countTry(ctx, network, browser); err != nil {
		return err
	}
	typed := strings.Map(func(r rune) rune {
		if r == '-' || unicode.IsSpace(r) { // people type it as the mail shows it
			return -1
		}
		return r
	}, *body.Code)

	var in *cameIn
	var err error
	for range 2 { // someone else may make the same account at this moment
		if in, err = a.comeInWithCode(ctx, r, a.hashCode(browser, typed)); err != nil || in != nil {
			break
		}
	}
	if err != nil {
		return err
	}
	if in == nil {
		return invalidCode()
	}
	a.forgiveCode(ctx, network, in.user.email)
	if !isApp(r) {
		a.setCookie(w, a.codeCookie(), "", -1)
	}
	if len(in.gone) > 0 {
		names := []string{}
		for _, one := range in.gone {
			if one == byPassword {
				names = append(names, "the old password")
			} else {
				names = append(names, a.nameOf(one))
			}
		}
		a.mailNotice(in.user, "Your email was confirmed, and "+strings.Join(names, " and ")+" taken out.", emails.AdviceReset)
	}
	if len(in.others) > 0 {
		a.mailNotice(in.user, "Someone signed in with a code sent to this address.", emails.AdviceReset, in.others...)
	}
	return a.answerSignedIn(w, r, in.user, in.made)
}

type cameIn struct {
	user   *userRow
	made   *newSession
	gone   []string // what opened the account until now
	others []string // what else opens it, when only a provider proved the address
}

// comeInWithCode signs in, or makes the account. It returns nil when someone else made it at this moment.
func (a *Auth) comeInWithCode(ctx context.Context, r *http.Request, hash string) (*cameIn, error) {
	var email string
	err := a.db.QueryRowContext(ctx, "SELECT email FROM auth_token WHERE token_hash = $1 AND purpose = $2 AND expires_at > $3",
		hash, signInCode, now()).Scan(&email)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, invalidCode()
	}
	if err != nil {
		return nil, err
	}

	in := &cameIn{}
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		// The user first, as when finishing a sign-up.
		in.user, err = scanUser(tx.QueryRowContext(ctx,
			"UPDATE auth_user SET updated_at = $1 WHERE email = $2 RETURNING "+userColumns, now(), email))
		if err != nil {
			return err
		}
		isNew := in.user == nil
		if isNew {
			proven := now()
			if in.user, err = addUser(ctx, tx, userRow{email: email, confirmedAt: &proven, fromMail: 1}); err != nil {
				return err
			}
			if in.user == nil {
				return errTwice
			}
		}
		done, err := tx.ExecContext(ctx, "DELETE FROM auth_token WHERE token_hash = $1 AND purpose = $2 AND expires_at > $3", hash, signInCode, now())
		if err != nil {
			return err
		}
		if n, err := done.RowsAffected(); err != nil {
			return err
		} else if n == 0 {
			return invalidCode()
		}

		switch {
		case isNew:
			if err := endSignUps(ctx, tx, email); err != nil {
				return err
			}
		case in.user.isUnproven():
			// Someone typed this address and nobody proved it, until now. What they made to come in must go.
			if in.gone, err = a.takeBack(ctx, tx, r, in.user); err != nil {
				return err
			}
			if err := a.endEverything(ctx, tx, in.user.id, ""); err != nil {
				return err
			}
		case in.user.fromMail == 0:
			// A provider proves an address as well as its inbox does, so what it opened stays.
			if in.others, err = a.waysIn(ctx, tx, in.user.id, ""); err != nil {
				return err
			}
		}
		in.made, err = a.makeSession(ctx, tx, r, in.user.id, nil)
		return err
	})
	if err == errTwice {
		return nil, nil
	}
	return in, err
}

var errTwice = errors.New("someone made this account at the same moment")
