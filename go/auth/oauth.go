package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// This is the one engine for every provider in providers.go.

// provider is one that is set up here.
type provider struct {
	facts
	id, secret string
}

// person is who a provider says someone is.
type person struct {
	id    string // permanent
	email string // "" when there is no verified one in a form we accept
	name  *string
}

func readProviders(env func(string) string) (map[string]*provider, error) {
	on := map[string]*provider{}
	for _, f := range knownProviders {
		prefix := strings.ToUpper(f.name)
		id, secret, err := pair(env, prefix+"_CLIENT_ID", prefix+"_CLIENT_SECRET")
		if err != nil {
			return nil, err
		}
		// Checked also when the provider is off: a leftover from testing should be noticed.
		for name, real := range f.pretend {
			address, err := pretend(env, name)
			if err != nil {
				return nil, err
			}
			if address != "" {
				f = f.movedTo(address, real)
			}
		}
		if id != "" {
			on[f.name] = &provider{f, id, secret}
		}
	}
	return on, nil
}

// movedTo points the facts at a pretend provider. It changes only its own copy.
func (f facts) movedTo(address, real string) facts {
	if real == "" {
		f.authorizeURL, f.tokenURL, f.issuers = address+"/authorize", address+"/token", []string{address}
		return f
	}
	move := func(url string) string {
		if path, ok := strings.CutPrefix(url, real); ok {
			return address + "/" + path
		}
		return url
	}
	f.authorizeURL, f.tokenURL = move(f.authorizeURL), move(f.tokenURL)
	if f.user != nil {
		user := *f.user
		user.url = move(user.url)
		f.user = &user
	}
	if f.emails != nil {
		emails := *f.emails
		emails.url = move(emails.url)
		f.emails = &emails
	}
	return f
}

// pretend reads the address of a test provider, which gets the client secret: only on this machine.
func pretend(env func(string) string, name string) (string, error) {
	value := env(name)
	if value == "" {
		return "", nil
	}
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || !isThisMachine(u.Hostname()) {
		return "", errors.New(name + " is only for tests, and must be an address on this machine")
	}
	return strings.TrimSuffix(value, "/"), nil
}

// provider returns the one with this name if it is on, and whether there is such a name at all.
func (a *Auth) provider(name string) (p *provider, known bool) {
	return a.settings.providers[name], slices.ContainsFunc(knownProviders, func(f facts) bool { return f.name == name })
}

func labelOf(name string) string {
	for _, f := range knownProviders {
		if f.name == name {
			return f.label
		}
	}
	return name
}

func (a *Auth) callbackURL(p *provider) string {
	return a.settings.URL + "/auth/" + p.name + "/callback"
}

func (a *Auth) goTo(p *provider, state, verifier, nonce string) string {
	challenge := sha256.Sum256([]byte(verifier))
	q := url.Values{
		"response_type":         {"code"},
		"client_id":             {p.id},
		"redirect_uri":          {a.callbackURL(p)},
		"scope":                 {p.scope},
		"state":                 {state},
		"code_challenge":        {base64.RawURLEncoding.EncodeToString(challenge[:])},
		"code_challenge_method": {"S256"},
	}
	if p.issuers != nil {
		q.Set("nonce", nonce)
	}
	for name, value := range p.extra {
		q.Set(name, value)
	}
	return p.authorizeURL + "?" + q.Encode()
}

type tokenAnswer struct {
	AccessToken string `json:"access_token"`
	IDToken     string `json:"id_token"`
	Error       string `json:"error"`
}

// providerClient never follows a redirect: it would carry the secret along.
var providerClient = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// ask trades the code and learns who it is. The whole visit gets 10 seconds.
func (a *Auth) ask(ctx context.Context, p *provider, code, verifier, nonce string) (*person, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {p.id},
		"client_secret": {p.secret},
		"code":          {code},
		"redirect_uri":  {a.callbackURL(p)},
		"code_verifier": {verifier},
	}
	req, err := http.NewRequestWithContext(ctx, "POST", p.tokenURL, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var answer tokenAnswer
	if err := fetchJSON(req, &answer); err != nil {
		return nil, err
	}
	if answer.Error != "" { // GitHub says so with status 200
		return nil, errors.New("the provider refused the code")
	}
	if p.issuers != nil {
		return p.readIDToken(answer.IDToken, nonce)
	}
	return p.askAPI(ctx, answer.AccessToken)
}

const largestAnswer = 1 << 20

func fetchJSON(req *http.Request, into any) error {
	req.Header.Set("Accept", "application/json")
	res, err := providerClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("%s answered %d", req.URL.Host, res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, largestAnswer+1))
	if err != nil {
		return err
	}
	if len(body) > largestAnswer {
		return fmt.Errorf("%s answered too much", req.URL.Host)
	}
	if json.Unmarshal(body, into, halfEmoji) != nil { // its error may quote the answer
		return fmt.Errorf("%s answered in a form we can't read", req.URL.Host)
	}
	return nil
}

// readIDToken checks what the provider says, claim by claim. The signature isn't checked because the
// token comes straight from the provider over TLS (OpenID Connect Core 3.1.3.7). Never pass one that
// came from anywhere else.
func (p *provider) readIDToken(token, nonce string) (*person, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, errors.New("no ID token")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, errors.New("an ID token we can't read")
	}
	var claims struct {
		Issuer        string         `json:"iss"`
		Audience      jsontext.Value `json:"aud"`
		Subject       string         `json:"sub"`
		Nonce         string         `json:"nonce"`
		Expires       float64        `json:"exp"`
		Issued        *float64       `json:"iat"`
		Email         jsontext.Value `json:"email"`
		EmailVerified jsontext.Value `json:"email_verified"`
		Name          jsontext.Value `json:"name"`
	}
	if json.Unmarshal(payload, &claims, halfEmoji) != nil {
		return nil, errors.New("an ID token we can't read")
	}
	time := float64(now())
	switch {
	case !slices.Contains(p.issuers, claims.Issuer):
		return nil, errors.New("the ID token has another issuer")
	case !isOnly(claims.Audience, p.id):
		return nil, errors.New("the ID token is for someone else")
	case claims.Expires <= time-60:
		return nil, errors.New("the ID token is old")
	case claims.Issued == nil || *claims.Issued > time+300:
		return nil, errors.New("the ID token is from the future")
	case claims.Nonce != nonce:
		return nil, errors.New("the ID token has another nonce")
	case !isProviderID(claims.Subject):
		return nil, errors.New("the ID token names no one")
	}
	who := &person{id: claims.Subject, name: fitName(asText(claims.Name))}
	if string(claims.EmailVerified) == "true" { // the word "true" in quotes doesn't count
		who.email, _ = readEmail(asText(claims.Email))
	}
	return who, nil
}

// isOnly accepts "id" and ["id"].
func isOnly(audience jsontext.Value, id string) bool {
	var many []string
	if json.Unmarshal(audience, &many) == nil && len(many) == 1 {
		return many[0] == id
	}
	return asText(audience) == id
}

func asText(value jsontext.Value) string {
	var text string
	if len(value) == 0 || json.Unmarshal(value, &text, halfEmoji) != nil {
		return ""
	}
	return text
}

func isProviderID(id string) bool {
	return id != "" && len(id) <= 255 && isPrintable(id)
}

// askAPI asks a provider without OpenID Connect who the access token belongs to.
func (p *provider) askAPI(ctx context.Context, token string) (*person, error) {
	if token == "" {
		return nil, errors.New("no access token")
	}
	var user map[string]jsontext.Value
	if err := getJSON(ctx, p.user.url, token, &user); err != nil {
		return nil, err
	}
	who := &person{id: idText(user[p.user.id]), name: fitName(asText(user[p.user.name]))}
	if !isProviderID(who.id) {
		return nil, errors.New("the provider named no one")
	}
	var emails []map[string]jsontext.Value
	if err := getJSON(ctx, p.emails.url, token, &emails); err != nil {
		return nil, err
	}
	for _, one := range emails {
		if string(one[p.emails.primary]) == "true" && string(one[p.emails.verified]) == "true" {
			who.email, _ = readEmail(asText(one[p.emails.email]))
			break
		}
	}
	return who, nil
}

// idText reads an id that is a text or a whole number. Never through a float: large ones would
// lose digits, and two people would share one.
func idText(value jsontext.Value) string {
	if n, err := strconv.ParseUint(string(value), 10, 64); err == nil && n > 0 {
		return strconv.FormatUint(n, 10)
	}
	return asText(value)
}

func getJSON(ctx context.Context, url, token string, into any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("User-Agent", "authism") // GitHub refuses requests without one
	return fetchJSON(req, into)
}
