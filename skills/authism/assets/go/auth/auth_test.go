package auth

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"slices"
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

// Go's own errors repeat the address, where a few providers want the secret, and parts of the answer.
func TestSecretStaysOutOfErrors(t *testing.T) {
	for _, answer := range []string{
		"", "token=hidden\r\n\r\n", "HTTP/1.1 302 Found\r\nLocation: http://[bad/?token=hidden\r\n\r\n",
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			connection, _, _ := http.NewResponseController(w).Hijack()
			connection.Write([]byte(answer))
			connection.Close()
		}))
		req, _ := http.NewRequest("GET", server.URL+"/token?secret=hidden", nil)
		if _, err := fetchJSON(req); err == nil || strings.Contains(err.Error(), "hidden") {
			t.Errorf("got %v", err)
		}
		server.Close()
	}
}

// Closing a connection takes the mail server a moment to notice, so 5 at a time can look like 6.
func TestBusyMailServerIsAskedAgain(t *testing.T) {
	server, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	kept := make(chan bool, 1)
	go func() {
		for visit := 0; ; visit++ {
			connection, err := server.Accept()
			if err != nil {
				return
			}
			if visit == 0 {
				fmt.Fprint(connection, "421 too many connections\r\n")
				connection.Close()
				continue
			}
			fmt.Fprint(connection, "220 hello\r\n")
			for lines := bufio.NewScanner(connection); lines.Scan(); {
				switch lines.Text() {
				case "DATA":
					fmt.Fprint(connection, "354 go on\r\n")
				case ".":
					kept <- true
					fmt.Fprint(connection, "250 kept\r\n")
				default:
					if verb, _, _ := strings.Cut(lines.Text(), " "); slices.Contains([]string{"EHLO", "MAIL", "RCPT", "QUIT"}, verb) {
						fmt.Fprint(connection, "250 ok\r\n")
					}
				}
			}
		}
	}()
	_, port, _ := net.SplitHostPort(server.Addr().String())
	a := &Auth{settings: &Settings{smtp: &smtpSettings{host: "127.0.0.1", port: port, tls: "none", from: &mail.Address{Address: "app@example.com"}}}}
	if err := a.send(t.Context(), "ana@example.com", "Hello", "Hello", "Hello"); err != nil || len(kept) != 1 {
		t.Errorf("not sent: %v", err)
	}
}

func TestMisspelledRole(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Error("a role that doesn't exist is accepted, and would let every member in")
		}
	}()
	(&Auth{}).RequireMember("Owner", http.NotFoundHandler())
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
