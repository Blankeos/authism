package auth

import (
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"
)

// This follows providers.json, and has no code of its own for any provider.

// person is who a provider says someone is.
type person struct {
	id      string // permanent
	email   string // only when the provider's word is good enough to open an account that has it
	claimed string // an address nobody proved: never store, trust or log it
	name    *string
	picture *string
}

func (a *Auth) callbackURL(p *provider) string { return a.settings.URL + "/auth/" + p.id + "/callback" }

// at is the address itself, or the same one at the server that plays every provider in a test.
func (a *Auth) at(address string) string {
	if rest, ok := strings.CutPrefix(address, "https://"); ok && a.settings.testProviders != "" {
		return a.settings.testProviders + "/" + rest
	}
	return address
}

// goTo says where the browser goes to ask.
func (a *Auth) goTo(ctx context.Context, p *provider, state, verifier, nonce string) (string, error) {
	p, err := a.ready(ctx, p)
	if err != nil {
		return "", err
	}
	idParam, _ := p.clientParams()
	q := map[string]string{"response_type": "code", idParam: p.clientID, "redirect_uri": a.callbackURL(p), "state": state}
	if p.Scope != "" {
		q["scope"] = p.Scope
	}
	if p.PKCE {
		challenge := sha256.Sum256([]byte(verifier))
		q["code_challenge"], q["code_challenge_method"] = base64.RawURLEncoding.EncodeToString(challenge[:]), "S256"
	}
	if p.Nonce {
		q["nonce"] = nonce
	}
	if p.FormPost {
		q["response_mode"] = "form_post"
	}
	maps.Copy(q, p.Params)
	address := a.at(p.Authorize) + "?" + escapeAll(q)
	if p.Fragment != "" {
		address += "#" + p.Fragment
	}
	return address, nil
}

func (p *provider) clientParams() (id, secret string) {
	if len(p.ClientParams) == 2 {
		return p.ClientParams[0], p.ClientParams[1]
	}
	return "client_id", "client_secret"
}

// ask trades the code and learns who it is. Each request gets 10 seconds, and all of them 25:
// less than the server's write timeout, so that the browser always hears how it ended.
func (a *Auth) ask(ctx context.Context, p *provider, code, verifier, nonce string, callback map[string]string) (*person, error) {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	p, err := a.ready(ctx, p)
	if err != nil {
		return nil, err
	}
	t := told{"settings": toJSON(p.values), "callback": toJSON(callback)}
	if t["token"], err = a.tradeCode(ctx, p, code, verifier, callback); err != nil {
		return nil, err
	}
	if p.Issuer != nil {
		if t["claims"], err = p.readIDToken(t.text("token.id_token"), nonce); err != nil {
			return nil, err
		}
	} else if t.text("token.access_token") == "" {
		return nil, errors.New("no access token") // some refuse a code with status 200
	}
	for _, request := range p.Requests {
		if t[request.name], err = a.request(ctx, p, &request.value, t); err != nil {
			return nil, err
		}
	}
	// Two answers about two people would let one borrow the other's email.
	if sub := t.look("user.sub"); p.Issuer != nil && sub != nil && asText(sub) != t.text("claims.sub") {
		return nil, errors.New("the answers are about two people")
	}
	return p.whoIs(t)
}

func (p *provider) whoIs(t told) (*person, error) {
	id, err := t.id(p.UserID)
	if err != nil {
		return nil, err
	}
	who := &person{id: id}
	email, _ := readEmail(t.text(p.Email))
	if p.Verified != nil && !slices.ContainsFunc(p.Verified, func(c check) bool { return !t.holds(c) }) {
		who.email = email
	} else {
		who.claimed = email
	}
	names := []string{}
	for _, path := range p.DisplayName {
		names = append(names, t.text(path))
	}
	who.name = fitName(strings.Join(names, " "))
	if strings.Contains(p.Picture, "{") {
		if address, err := t.fill(p.Picture, escape); err == nil {
			who.picture = fitPicture(address)
		}
	} else {
		who.picture = fitPicture(t.text(p.Picture))
	}
	return who, nil
}

func (a *Auth) tradeCode(ctx context.Context, p *provider, code, verifier string, callback map[string]string) (jsontext.Value, error) {
	secret := p.secret
	if p.SignedSecret != "" {
		var err error
		if secret, err = p.signSecret(); err != nil {
			return nil, err
		}
	}
	fields := map[string]string{"grant_type": "authorization_code", "code": code, "redirect_uri": a.callbackURL(p)}
	if p.PKCE {
		fields["code_verifier"] = verifier
	}
	if p.TokenAuth != "basic" {
		idParam, secretParam := p.clientParams()
		fields[idParam], fields[secretParam] = p.clientID, secret
	}
	for _, name := range p.TokenExtras {
		fields[name] = callback[name]
	}

	method, address, kind, body := "POST", a.at(p.Token), "application/x-www-form-urlencoded", escapeAll(fields)
	switch p.TokenStyle {
	case "query":
		method, address, kind, body = "GET", address+"?"+body, "", ""
	case "json":
		kind, body = "application/json", string(toJSON(fields))
	}
	req, err := http.NewRequestWithContext(ctx, method, address, strings.NewReader(body))
	if err != nil {
		return nil, errors.New("the token address can't be read") // the error could hold the secret
	}
	if kind != "" {
		req.Header.Set("Content-Type", kind)
	}
	if p.TokenAuth == "basic" {
		req.SetBasicAuth(escape(p.clientID), escape(secret))
	}
	for name, value := range p.TokenHeaders {
		req.Header.Set(name, value)
	}
	return fetchJSON(req)
}

// signSecret makes the short signed note that Apple wants instead of a fixed secret.
func (p *provider) signSecret() (string, error) {
	issued, b64 := now(), base64.RawURLEncoding
	note := b64.EncodeToString(toJSON(map[string]string{"alg": "ES256", "kid": p.values["key_id"]})) + "." +
		b64.EncodeToString(toJSON(map[string]any{
			"iss": p.values["team_id"], "iat": issued, "exp": issued + 5*minute, "aud": p.SignedSecret, "sub": p.clientID,
		}))
	sum := sha256.Sum256([]byte(note))
	r, s, err := ecdsa.Sign(rand.Reader, p.key, sum[:])
	if err != nil {
		return "", err
	}
	signature := make([]byte, 64) // two numbers of 32 bytes, not the ASN.1 that Go usually writes
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return note + "." + b64.EncodeToString(signature), nil
}

// request asks one of the provider's own addresses with the access token.
func (a *Auth) request(ctx context.Context, p *provider, r *requestFacts, t told) (jsontext.Value, error) {
	token := t.text("token.access_token")
	if token == "" {
		return nil, errors.New("no access token")
	}
	values := maps.Clone(t)
	values["access_token"], values["client_id"] = toJSON(token), toJSON(p.clientID)

	address, err := values.fill(a.at(r.URL), escape)
	if err != nil {
		return nil, err
	}
	body, kind := string(r.JSON), "application/json"
	if r.Form != nil {
		form := map[string]string{}
		for name, value := range r.Form {
			if form[name], err = values.fill(value, asItIs); err != nil {
				return nil, err
			}
		}
		body, kind = escapeAll(form), "application/x-www-form-urlencoded"
	}
	req, err := http.NewRequestWithContext(ctx, or(r.Method, "GET"), address, strings.NewReader(body))
	if err != nil {
		return nil, errors.New("an address can't be read") // the error could hold the token
	}
	if body != "" {
		req.Header.Set("Content-Type", kind)
	}
	if r.Bearer == nil || *r.Bearer {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for name, value := range r.Headers {
		if value, err = values.fill(value, asItIs); err != nil {
			return nil, err
		}
		req.Header.Set(name, value)
	}
	answer, err := fetchJSON(req)
	if err != nil || r.Pick == nil {
		return answer, err
	}
	var list []jsontext.Value
	if json.Unmarshal(answer, &list, halfEmoji) != nil {
		return nil, fmt.Errorf("%s didn't answer with a list", req.URL.Host)
	}
	for _, one := range list {
		if picked(one, r.Pick) {
			return one, nil
		}
	}
	return nil, nil
}

func picked(one jsontext.Value, pick map[string]jsontext.Value) bool {
	for name, wanted := range pick {
		if !isOneOf(lookIn(one, name), []jsontext.Value{wanted}) {
			return false
		}
	}
	return true
}

// providerClient never follows a redirect: it would carry the secret along.
var providerClient = &http.Client{
	Timeout:       10 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

const largestAnswer = 1 << 20

func fetchJSON(req *http.Request) (jsontext.Value, error) {
	if req.Header.Get("Accept") == "" {
		req.Header.Set("Accept", "application/json")
	}
	req.Header.Set("User-Agent", "authism") // some refuse a request without one
	res, err := providerClient.Do(req)
	if err != nil {
		// Most of Go's errors repeat the address, which may hold the secret, or what the provider said.
		var network *net.OpError
		switch {
		case errors.As(err, &network):
			return nil, fmt.Errorf("%s can't be reached: %w", req.URL.Host, network)
		case errors.Is(err, context.DeadlineExceeded):
			return nil, fmt.Errorf("%s didn't answer in time", req.URL.Host)
		}
		return nil, fmt.Errorf("%s didn't answer as it should", req.URL.Host)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s answered %d", req.URL.Host, res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, largestAnswer+1))
	if err != nil {
		return nil, err
	}
	if len(body) > largestAnswer {
		return nil, fmt.Errorf("%s answered too much", req.URL.Host)
	}
	var answer jsontext.Value
	if json.Unmarshal(body, &answer, halfEmoji) != nil { // its error may quote a token
		return nil, fmt.Errorf("%s didn't answer in JSON", req.URL.Host)
	}
	return answer, nil
}

// readIDToken checks an ID token claim by claim. The signature isn't checked because the token comes
// straight from the provider over TLS (OpenID Connect Core 3.1.3.7). Never pass one that came from
// anywhere else.
func (p *provider) readIDToken(token, nonce string) (jsontext.Value, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil, errors.New("no ID token")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, errors.New("an ID token we can't read")
	}
	var claims struct {
		Issuer   string         `json:"iss"`
		Audience jsontext.Value `json:"aud"`
		Subject  string         `json:"sub"`
		Nonce    string         `json:"nonce"`
		Expires  float64        `json:"exp"`
		Issued   *float64       `json:"iat"`
	}
	if json.Unmarshal(payload, &claims, halfEmoji) != nil {
		return nil, errors.New("an ID token we can't read")
	}
	t, atPresent := told{"claims": payload}, float64(now())
	switch {
	case !slices.ContainsFunc(p.Issuer, func(issuer string) bool {
		filled, err := t.fill(issuer, asItIs)
		return err == nil && filled == claims.Issuer
	}):
		return nil, errors.New("the ID token has another issuer")
	case !isOnly(claims.Audience, p.clientID):
		return nil, errors.New("the ID token is for someone else")
	case claims.Expires <= atPresent-60:
		return nil, errors.New("the ID token is old")
	case claims.Issued == nil || *claims.Issued > atPresent+300:
		return nil, errors.New("the ID token is from the future")
	case p.Nonce && claims.Nonce != nonce:
		return nil, errors.New("the ID token has another nonce")
	case claims.Subject == "":
		return nil, errors.New("the ID token names no one")
	}
	for _, part := range p.Settings {
		value, facts := p.values[part.name], part.value
		if facts.Claim != "" && !slices.Contains(facts.Any, value) && t.text(facts.Claim) != value {
			return nil, errors.New("the ID token has another " + part.name)
		}
	}
	return payload, nil
}

// isOnly accepts "id" and ["id"].
func isOnly(audience jsontext.Value, id string) bool {
	var many []string
	if json.Unmarshal(audience, &many) == nil && len(many) == 1 {
		return many[0] == id
	}
	return asText(audience) == id
}

// ready finds the addresses of a provider that is named by its issuer, once.
func (a *Auth) ready(ctx context.Context, p *provider) (*provider, error) {
	if !p.Discover {
		return p, nil
	}
	if found := p.found.Load(); found != nil {
		return found, nil
	}
	issuer := p.Issuer[0]
	req, err := http.NewRequestWithContext(ctx, "GET", a.at(strings.TrimSuffix(issuer, "/"))+"/.well-known/openid-configuration", nil)
	if err != nil {
		return nil, err
	}
	body, err := fetchJSON(req)
	if err != nil {
		return nil, err
	}
	var document struct {
		Issuer      string   `json:"issuer"`
		Authorize   string   `json:"authorization_endpoint"`
		Token       string   `json:"token_endpoint"`
		User        string   `json:"userinfo_endpoint"`
		AuthMethods []string `json:"token_endpoint_auth_methods_supported"`
	}
	if json.Unmarshal(body, &document, halfEmoji) != nil {
		return nil, errors.New("a discovery document we can't read")
	}
	if document.Issuer != issuer {
		return nil, errors.New("the discovery document is another issuer's")
	}
	for _, address := range []string{document.Authorize, document.Token, document.User} {
		if !isSafeAddress(address, a.settings.https()) {
			return nil, errors.New("the discovery document has an address we can't use")
		}
	}
	found := *p
	found.Discover = false
	found.Authorize, found.Token = document.Authorize, document.Token
	found.Requests = inOrder[requestFacts]{{"user", requestFacts{URL: document.User}}}
	if !slices.Contains(document.AuthMethods, "client_secret_post") {
		found.TokenAuth = "basic"
	}
	p.found.Store(&found)
	return &found, nil
}
