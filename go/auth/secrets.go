package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"regexp"
)

// newSecret returns 32 random bytes as 43 characters. crypto/rand never fails: it stops the
// program rather than return anything weaker.
func newSecret() string {
	b := make([]byte, 32)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// hashSecret is what the database keeps. A fast hash is enough: nobody guesses 256 random bits.
func hashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

// newID names a row. It is not a secret.
func newID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

var goodID = regexp.MustCompile(`^[a-z0-9]{1,64}$`)

// isID tells whether a path could hold one of our ids.
func isID(value string) bool { return goodID.MatchString(value) }

// asSecret returns "" for anything this server can't have made.
func asSecret(value string) string {
	if !isSecret(value) {
		return ""
	}
	return value
}

var goodSecret = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)

// isSecret tells whether a value from outside could be one of ours at all.
func isSecret(value string) bool { return goodSecret.MatchString(value) }
