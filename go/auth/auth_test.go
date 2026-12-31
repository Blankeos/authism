package auth

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

// Only what the shared suite can't see over HTTP belongs here.

func TestCloseFinishesWaitingWork(t *testing.T) {
	a := &Auth{jobs: make(chan job, 10), done: make(chan struct{})}
	a.ctx, a.giveUp = context.WithCancel(t.Context())
	var done atomic.Int32
	for range 5 {
		a.later("a test", func(context.Context) error { done.Add(1); return nil })
	}
	a.later("a test", func(context.Context) error { panic("a bad mail") })
	a.work.Go(a.doJobs)
	a.Close()
	if done.Load() != 5 {
		t.Errorf("%d of 5 were done", done.Load())
	}
	// A request can outlive the server, and an app can close twice.
	a.later("a test", func(context.Context) error { t.Error("ran after Close"); return nil })
	a.Close()
}

// A few providers want the secret in the address, which Go's own errors repeat.
func TestSecretStaysOutOfErrors(t *testing.T) {
	req, _ := http.NewRequest("GET", "http://127.0.0.1:1/token?secret=hidden", nil)
	if _, err := fetchJSON(req); err == nil || strings.Contains(err.Error(), "hidden") {
		t.Errorf("got %v", err)
	}
}

func TestDangerousStoredHashes(t *testing.T) {
	const rest = "$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA"
	if _, _, _, err := readHash("$argon2id$v=19$m=65536,t=3,p=4" + rest); err != nil {
		t.Error("an ordinary hash is refused")
	}
	for _, stored := range []string{
		"$argon2id$v=19$m=4294967295,t=2,p=1" + rest, "$argon2id$v=19$m=19456,t=4294967295,p=1" + rest,
		"$argon2id$v=19$m=19456,t=0,p=1" + rest, "$argon2id$v=19$m=19456,t=2,p=1x" + rest,
		"$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$", "",
	} {
		if _, _, _, err := readHash(stored); err == nil {
			t.Errorf("%q is accepted", stored)
		}
	}
}
