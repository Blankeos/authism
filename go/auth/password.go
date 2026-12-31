package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"

	"golang.org/x/crypto/argon2"
)

// cost is what every new hash is made with.
var cost = argonCost{memory: 19456, time: 2, threads: 1}

type argonCost struct {
	memory, time uint32
	threads      uint8
}

// hasher hashes a few passwords at a time and lets the rest wait: each takes 19 MiB.
type hasher struct {
	turns chan struct{}
	dummy string
}

func newHasher() *hasher {
	h := &hasher{turns: make(chan struct{}, runtime.GOMAXPROCS(0))}
	// Checked when there is no account, so that takes as long.
	h.dummy = hashNow(newSecret())
	return h
}

func (h *hasher) wait(ctx context.Context) (done func(), err error) {
	select {
	case h.turns <- struct{}{}:
		return func() { <-h.turns }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (h *hasher) hash(ctx context.Context, password string) (string, error) {
	done, err := h.wait(ctx)
	if err != nil {
		return "", err
	}
	defer done()
	return hashNow(password), nil
}

func hashNow(password string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(password), salt, cost.time, cost.memory, cost.threads, 32)
	b64 := base64.RawStdEncoding
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, cost.memory, cost.time, cost.threads, b64.EncodeToString(salt), b64.EncodeToString(key))
}

// verify checks a password against a stored hash, or against the dummy when there is none.
func (h *hasher) verify(ctx context.Context, stored *string, password string) (bool, error) {
	against := h.dummy
	if stored != nil {
		against = *stored
	}
	with, salt, key, err := readHash(against)
	if err != nil {
		return false, err
	}
	done, err := h.wait(ctx)
	if err != nil {
		return false, err
	}
	defer done()
	got := argon2.IDKey([]byte(password), salt, with.time, with.memory, with.threads, uint32(len(key)))
	return subtle.ConstantTimeCompare(got, key) == 1 && stored != nil, nil
}

// isOutdated says whether a hash was made with other settings than today's.
func isOutdated(stored string) bool {
	with, _, _, err := readHash(stored)
	return err != nil || with != cost
}

var errHash = errors.New("a stored password hash can't be read")

func readHash(stored string) (with argonCost, salt, key []byte, err error) {
	parts := strings.Split(stored, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" || parts[2] != fmt.Sprintf("v=%d", argon2.Version) {
		return with, nil, nil, errHash
	}
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &with.memory, &with.time, &with.threads); err != nil {
		return with, nil, nil, errHash
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(parts[4])
	key, err2 := base64.RawStdEncoding.DecodeString(parts[5])
	// A bad row must not take all the memory, or hold a turn for hours.
	if with.memory > 1<<20 || with.time > 20 || parts[3] != fmt.Sprintf("m=%d,t=%d,p=%d", with.memory, with.time, with.threads) {
		return with, nil, nil, errHash
	}
	// argon2 panics on zero, and an empty key would match every password.
	if err1 != nil || err2 != nil || with.time < 1 || with.threads < 1 || len(key) < 16 || len(salt) < 8 {
		return with, nil, nil, errHash
	}
	return with, salt, key, nil
}
