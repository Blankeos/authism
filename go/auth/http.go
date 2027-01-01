package auth

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"path"
	"runtime/debug"
	"strconv"
	"strings"
	"unicode/utf8"
)

// refusal is an error the person may see. Everything else becomes a plain 500.
type refusal struct {
	status        int
	code, message string
	retryAfter    int64
}

func (r *refusal) Error() string { return r.code }

func badRequest() error {
	return &refusal{status: 400, code: "invalid_request", message: "This request is not in the right form."}
}
func invalidEmail() error {
	return &refusal{status: 400, code: "invalid_email", message: "That is not an email address we can use."}
}
func weakPassword() error {
	return &refusal{status: 400, code: "weak_password", message: "Choose a password of 8 characters or more that is hard to guess."}
}
func invalidToken() error {
	return &refusal{status: 400, code: "invalid_token", message: "This link is old or was already used. Ask for a new one."}
}
func invalidCode() error {
	return &refusal{status: 400, code: "invalid_code", message: "That code is wrong, old or already used. Check it, or ask for a new one."}
}
func invalidAppCode() error {
	return &refusal{status: 400, code: "invalid_code", message: "This sign-in is old or was already used. Start again."}
}
func signedOut() error {
	return &refusal{status: 401, code: "signed_out", message: "Sign in first."}
}
func wrongPassword() error {
	return &refusal{status: 401, code: "invalid_credentials", message: "That email and password don't match."}
}
func signInAgain() error {
	return &refusal{status: 403, code: "sign_in_again", message: "Sign in again to do this."}
}
func (a *Auth) confirmFirst() error {
	message := "Confirm your email first. We sent you a link."
	if !a.settings.hasMail() {
		message = "Your email has to be confirmed first."
	}
	return &refusal{status: 403, code: "confirm_email", message: message}
}
func tooLarge() error {
	return &refusal{status: 413, code: "too_large", message: "This request is too large."}
}
func notFound() error {
	return &refusal{status: 404, code: "not_found", message: "There is nothing here."}
}
func methodOff() error {
	return &refusal{status: 404, code: "method_off", message: "That is not set up here."}
}
func noEmail() error {
	return &refusal{status: 409, code: "no_email", message: "Add an email first. A password needs one to go with it."}
}
func emailTaken() error {
	return &refusal{status: 409, code: "email_taken", message: "That address already has an account."}
}

// handler answers a request, or returns why not.
type handler func(w http.ResponseWriter, r *http.Request) error

// guard is what every request under /auth passes, whichever endpoint it is for. Only the form of a
// provider, which comes from another site, does without.
func (a *Auth) guard(next handler) http.Handler { return a.answer(a.checked(next)) }

func (a *Auth) checked(next handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := a.checkSite(r); err != nil {
			return err
		}
		r, err := readBody(r)
		if err != nil {
			return err
		}
		return next(w, r)
	}
}

func (a *Auth) answer(next handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				// The kind only: a value could hold something typed.
				log.Printf("auth: a request panicked: %T\n%s", v, debug.Stack())
				answerError(w, errors.New("panic"))
			}
		}()
		if err := next(w, r); err != nil {
			report("a request failed", err)
			answerError(w, err)
		}
	})
}

func answerJSON(w http.ResponseWriter, status int, value any) error {
	body, err := json.Marshal(value, json.Deterministic(true)) // equal answers must be equal bytes
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	w.Write(body) // fails only when the browser is gone
	return nil
}

// done is the answer where there is nothing to show.
var done = map[string]bool{"ok": true}

func answerOK(w http.ResponseWriter) error { return answerJSON(w, 200, done) }

func answerError(w http.ResponseWriter, err error) {
	var no *refusal
	if !errors.As(err, &no) {
		no = &refusal{status: 500, code: "internal", message: "Something went wrong. Try again."}
	}
	if no.retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.FormatInt(no.retryAfter, 10))
	}
	answerJSON(w, no.status, map[string]any{"error": map[string]string{"code": no.code, "message": no.message}})
}

// report logs what went wrong on our side: refusals and people who left are not.
func report(what string, err error) {
	var no *refusal
	if err != nil && !errors.As(err, &no) && !errors.Is(err, context.Canceled) {
		log.Printf("auth: %s: %v", what, err)
	}
}

// bearerOf returns what follows Bearer in the Authorization header. Other kinds are not for us.
func bearerOf(r *http.Request) (token string, found bool) {
	kind, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if !strings.EqualFold(kind, "Bearer") {
		return "", false
	}
	return strings.TrimSpace(token), true
}

// isApp is true for a phone app, which holds its token itself and says so. Its cookies are never read, and
// it gets none. A page can't pass for one: checkSite refuses whatever has a browser's headers, and a script
// can't take those away.
func isApp(r *http.Request) bool {
	_, bearer := bearerOf(r)
	return bearer || r.Header.Get("Auth-Client") == "app"
}

// checkSite refuses changes that another site asks for, and pages that pass for an app.
func (a *Auth) checkSite(r *http.Request) error {
	origins, sites := r.Header.Values("Origin"), r.Header.Values("Sec-Fetch-Site")
	if isApp(r) {
		if len(origins) > 0 || len(sites) > 0 {
			return crossSite()
		}
		return nil
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return nil
	}
	for _, origin := range origins {
		if origin != a.settings.URL {
			return crossSite()
		}
	}
	for _, site := range sites {
		if site != "same-origin" && site != "none" {
			return crossSite()
		}
	}
	return nil
}

func crossSite() error {
	return &refusal{status: 403, code: "cross_site", message: "This request came from another site."}
}

const largestBody = 16 << 10

type bodyKey struct{}

// readBody checks the body of every request that may change something, also where no field is
// asked for, and keeps it for readFields.
func readBody(r *http.Request) (*http.Request, error) {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return r, nil
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, largestBody+1))
	if err != nil {
		return nil, badRequest()
	}
	if len(body) == 0 {
		body = []byte("{}")
	} else if kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || kind != "application/json" {
		return nil, &refusal{status: 415, code: "not_json", message: "Send JSON."}
	}
	if len(body) > largestBody {
		return nil, tooLarge()
	}
	var object struct{}
	if !bytes.HasPrefix(bytes.TrimLeft(body, " \t\r\n"), []byte("{")) || !utf8.Valid(body) || json.Unmarshal(body, &object, halfEmoji) != nil {
		return nil, badRequest()
	}
	return r.WithContext(context.WithValue(r.Context(), bodyKey{}, body)), nil
}

// halfEmoji lets "\ud83c" through as U+FFFD, as JavaScript does: pages can send half an emoji.
var halfEmoji = jsontext.AllowInvalidUTF8(true)

// readFields fills a struct of pointers from the body. A field left out, or null, stays nil.
// encoding/json/v2 matches names exactly, and refuses a name given twice.
func readFields(r *http.Request, into any) error {
	body, _ := r.Context().Value(bodyKey{}).([]byte)
	if json.Unmarshal(body, into, halfEmoji) != nil {
		return badRequest()
	}
	return nil
}

// need returns the texts of fields that must be there.
func need(fields ...*string) error {
	for _, field := range fields {
		if field == nil {
			return badRequest()
		}
	}
	return noNUL(fields...)
}

// noNUL refuses what PostgreSQL can't store.
func noNUL(fields ...*string) error {
	for _, field := range fields {
		if field != nil && strings.ContainsRune(*field, 0) {
			return badRequest()
		}
	}
	return nil
}

// addressOf says who is asking: the connection's own address, or what your proxies say, counted
// from the right. Everything further left was written by whoever sent the request.
func (a *Auth) addressOf(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	own, _ := plainAddress(host)
	if n := a.settings.TrustedProxies; n > 0 {
		forwarded := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
		if n <= len(forwarded) {
			if address, ok := plainAddress(strings.TrimSpace(forwarded[len(forwarded)-n])); ok {
				return address
			}
		}
	}
	return own
}

// plainAddress spells an address one way, with IPv4 written as IPv6 turned back into IPv4.
func plainAddress(text string) (string, bool) {
	address, err := netip.ParseAddr(text)
	if err != nil {
		return "unknown", false
	}
	return address.Unmap().WithZone("").String(), true
}

// networkOf is what limits count by: one home or server usually holds a whole /64 of IPv6.
func networkOf(address string) string {
	ip, err := netip.ParseAddr(address)
	if err != nil || ip.Is4() {
		return address
	}
	b := ip.As16()
	return fmt.Sprintf("%x:%x:%x:%x::/64",
		uint16(b[0])<<8|uint16(b[1]), uint16(b[2])<<8|uint16(b[3]), uint16(b[4])<<8|uint16(b[5]), uint16(b[6])<<8|uint16(b[7]))
}

// isCleanPath is false for paths ServeMux would redirect somewhere else.
func isCleanPath(p string) bool { return path.Clean(p) == p }
