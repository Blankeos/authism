package auth

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"regexp"
)

// Phone apps. An app keeps its session token itself, and goes to a provider through the phone's browser. A
// one-time code brings the person back into the app (RFC 8252, RFC 7636).

const (
	appSignIn = "app_sign_in"
	appLink   = "app_link"
)

// appCode is what a code from the browser is worth, together with the verifier that only the app has.
type appCode struct {
	purpose        string
	provider       string
	userID         *string // who signs in
	providerUserID *string // who they are at the provider that is to be linked
}

// makeAppCode returns a code for the app's address. Others on the phone may see it there.
func makeAppCode(ctx context.Context, tx *sql.Tx, challenge string, c appCode) (string, error) {
	code, time := newSecret(), now()
	_, err := tx.ExecContext(ctx, `
		INSERT INTO auth_token (token_hash, purpose, user_id, code_challenge, provider, provider_user_id, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		hashSecret(code), c.purpose, c.userID, challenge, c.provider, c.providerUserID, time, time+minute)
	return code, err
}

// findAppCode finds a code only together with its verifier: a wrong one uses nothing up.
func (a *Auth) findAppCode(ctx context.Context, purpose, code, verifier string) (*appCode, error) {
	c := appCode{purpose: purpose}
	err := a.db.QueryRowContext(ctx, `
		SELECT provider, user_id, provider_user_id FROM auth_token
		WHERE token_hash = $1 AND purpose = $2 AND code_challenge = $3 AND expires_at > $4`,
		hashSecret(code), purpose, challengeOf(verifier), now()).Scan(&c.provider, &c.userID, &c.providerUserID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, invalidAppCode()
	}
	return &c, err
}

// useAppCode uses it up: of two requests at once, one gets the row.
func useAppCode(ctx context.Context, tx *sql.Tx, code string) error {
	done, err := tx.ExecContext(ctx, "DELETE FROM auth_token WHERE token_hash = $1 AND expires_at > $2", hashSecret(code), now())
	if err != nil {
		return err
	}
	n, err := done.RowsAffected()
	if err == nil && n == 0 {
		return invalidAppCode()
	}
	return err
}

// challengeOf is what someone shows first who will show the verifier later (PKCE, S256).
func challengeOf(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

var goodVerifier = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)

func readAppCodeFields(r *http.Request) (code, verifier string, err error) {
	var body struct {
		Code     *string `json:"code"`
		Verifier *string `json:"code_verifier"`
	}
	if err := errors.Join(readFields(r, &body), need(body.Code, body.Verifier)); err != nil {
		return "", "", err
	}
	if !goodVerifier.MatchString(*body.Verifier) {
		return "", "", badRequest()
	}
	return *body.Code, *body.Verifier, nil
}

// postAppSignIn trades a code for a session. Only for apps: the answer holds the token.
func (a *Auth) postAppSignIn(w http.ResponseWriter, r *http.Request) error {
	if !isApp(r) {
		return badRequest()
	}
	ctx := r.Context()
	code, verifier, err := readAppCodeFields(r)
	if err != nil {
		return err
	}
	found, err := a.findAppCode(ctx, appSignIn, code, verifier)
	if err != nil {
		return err
	}
	if found.userID == nil { // the account was deleted
		return invalidAppCode()
	}
	var user *userRow
	var made *newSession
	err = a.inTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		if user, err = touchUser(ctx, tx, *found.userID); err != nil {
			return err
		}
		if user == nil {
			return invalidAppCode()
		}
		if err := useAppCode(ctx, tx, code); err != nil {
			return err
		}
		made, err = a.makeSession(ctx, tx, r, user.id, &found.provider)
		return err
	})
	if err != nil {
		return err
	}
	return a.answerSignedIn(w, r, user, made)
}

// postAppLink links with the app's own token, which says whose account it is. So a code that someone else
// started is worth nothing here.
func (a *Auth) postAppLink(w http.ResponseWriter, r *http.Request) error {
	p, err := a.needProvider(r)
	if err != nil {
		return err
	}
	if !isApp(r) {
		return badRequest()
	}
	ctx := r.Context()
	code, verifier, err := readAppCodeFields(r)
	if err != nil {
		return err
	}
	who, err := a.needFreshUser(w, r)
	if err != nil {
		return err
	}
	found, err := a.findAppCode(ctx, appLink, code, verifier)
	if err != nil {
		return err
	}
	if found.provider != p.id {
		return invalidAppCode()
	}
	linked, err := a.linkAccount(ctx, who, p, *found.providerUserID, func(ctx context.Context, tx *sql.Tx) error {
		return useAppCode(ctx, tx, code)
	})
	if err != nil {
		return err
	}
	if !linked {
		return &refusal{status: 409, code: "already_linked", message: "That account is linked already, here or to someone else."}
	}
	return answerOK(w)
}
