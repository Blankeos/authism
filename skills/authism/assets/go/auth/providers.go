package auth

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/x509"
	_ "embed"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"encoding/pem"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Every provider, for every language. references/provider-data.md says what each field means.
//
//go:embed providers.json
var providerFile []byte

// facts is one entry of providers.json. Nothing here knows a provider by name.
type facts struct {
	Name     string             `json:"name"`
	Settings inOrder[partFacts] `json:"settings"`

	Authorize    string            `json:"authorize"`
	Params       map[string]string `json:"params"`
	Scope        string            `json:"scope"`
	Fragment     string            `json:"fragment"`
	ClientParams []string          `json:"client_params"`
	PKCE         bool              `json:"pkce"`
	FormPost     bool              `json:"form_post"`
	Callback     []string          `json:"callback"`
	Cancelled    []string          `json:"cancelled"`

	Token        string            `json:"token"`
	TokenAuth    string            `json:"token_auth"`
	TokenStyle   string            `json:"token_style"`
	TokenHeaders map[string]string `json:"token_headers"`
	TokenExtras  []string          `json:"token_extras"`
	SignedSecret string            `json:"signed_secret"`

	Issuer      oneOrMore             `json:"issuer"`
	Nonce       bool                  `json:"nonce"`
	Discover    bool                  `json:"discover"`
	Requests    inOrder[requestFacts] `json:"requests"`
	UserID      oneOrMore             `json:"user_id"`
	DisplayName oneOrMore             `json:"display_name"`
	Picture     string                `json:"picture"`
	Email       string                `json:"email"`
	Verified    []check               `json:"verified"`

	About jsontext.Value `json:"about"` // for people
}

// partFacts is a setting beside the client's id and secret.
type partFacts struct {
	Default *string  `json:"default"`
	Claim   string   `json:"claim"`
	Any     []string `json:"any"`
}

type requestFacts struct {
	URL     string                    `json:"url"`
	Method  string                    `json:"method"`
	Headers map[string]string         `json:"headers"`
	Bearer  *bool                     `json:"bearer"`
	JSON    jsontext.Value            `json:"json"`
	Form    map[string]string         `json:"form"`
	Pick    map[string]jsontext.Value `json:"pick"`
}

type check struct {
	Path string           `json:"path"`
	Is   []jsontext.Value `json:"is"`
	Ends string           `json:"ends"`
	Any  []check          `json:"any"`
}

// inOrder is a JSON object whose order counts, which a map would lose.
type inOrder[T any] []named[T]

type named[T any] struct {
	name  string
	value T
}

func (list *inOrder[T]) UnmarshalJSONFrom(d *jsontext.Decoder) error {
	if token, err := d.ReadToken(); err != nil || token.Kind() != '{' {
		return errors.Join(err, errors.New("not an object"))
	}
	for d.PeekKind() != '}' {
		var one named[T]
		if err := errors.Join(json.UnmarshalDecode(d, &one.name), json.UnmarshalDecode(d, &one.value)); err != nil {
			return err
		}
		*list = append(*list, one)
	}
	_, err := d.ReadToken()
	return err
}

// oneOrMore reads "a" and ["a", "b"].
type oneOrMore []string

func (list *oneOrMore) UnmarshalJSONFrom(d *jsontext.Decoder) error {
	if d.PeekKind() == '[' {
		return json.UnmarshalDecode(d, (*[]string)(list))
	}
	*list = make(oneOrMore, 1)
	return json.UnmarshalDecode(d, &(*list)[0])
}

// provider is one that is set up here.
type provider struct {
	facts
	id               string // google
	clientID, secret string
	key              *ecdsa.PrivateKey // signs the secret, where a fixed one won't do
	values           map[string]string
	discovery        *discovery
}

// readProviders returns the ones that are on, and the name of every one there is.
func readProviders(env func(string) string, https bool) (on []*provider, known []string, err error) {
	var file inOrder[jsontext.Value]
	if err := json.Unmarshal(providerFile, &file); err != nil {
		return nil, nil, fmt.Errorf("providers.json: %w", err)
	}
	for _, entry := range file {
		known = append(known, entry.name)
		p, err := readProvider(env, https, entry.name, entry.value)
		if err != nil {
			return nil, nil, err
		}
		if p != nil {
			on = append(on, p)
		}
	}
	return on, known, nil
}

var place = regexp.MustCompile(`\{([a-z_]+)\}`)

func readProvider(env func(string) string, https bool, id string, entry jsontext.Value) (*provider, error) {
	p := &provider{id: id, values: map[string]string{}, discovery: new(discovery)}
	// A field that nothing here follows must be noticed, not skipped.
	strict := json.RejectUnknownMembers(true)
	if err := json.Unmarshal(entry, &p.facts, strict); err != nil {
		return nil, fmt.Errorf("providers.json, %s: %w", id, err)
	}
	variable := func(part string) string { return strings.ToUpper(id + "_" + part) }

	needed, given := []string{variable("client_id")}, ""
	if p.SignedSecret == "" {
		needed = append(needed, variable("client_secret"))
	}
	all := slices.Clone(needed)
	for _, part := range p.Settings {
		all = append(all, variable(part.name))
		if part.value.Default == nil {
			needed = append(needed, variable(part.name))
		}
	}
	for _, name := range all {
		if env(name) != "" {
			given = name
		}
	}
	if given == "" {
		return nil, nil
	}
	for _, name := range needed {
		if env(name) == "" {
			return nil, fmt.Errorf("%s is not set, but %s is", name, given)
		}
	}
	p.clientID, p.secret = env(variable("client_id")), env(variable("client_secret"))

	for _, part := range p.Settings {
		name := variable(part.name)
		value := env(name)
		if value == "" {
			value = *part.value.Default
		}
		if err := p.readPart(name, part.name, value, part.value, https); err != nil {
			return nil, err
		}
	}
	filled := place.ReplaceAllFunc(entry, func(found []byte) []byte {
		value, ok := p.values[string(found[1:len(found)-1])]
		if !ok {
			return found
		}
		text, _ := jsontext.AppendQuote(nil, value)
		return text[1 : len(text)-1]
	})
	p.facts = facts{}
	if err := json.Unmarshal(filled, &p.facts, strict); err != nil {
		return nil, fmt.Errorf("providers.json, %s: its settings don't fit", id)
	}
	return p, nil
}

var (
	onlyName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
	uuid     = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
)

// readPart checks a setting that ends up inside an address, or in a comparison.
func (p *provider) readPart(name, part, value string, facts partFacts, https bool) error {
	switch part {
	case "issuer":
		if !isSafeAddress(value, https) || strings.Contains(value, "?") {
			return errors.New(name + " must be an https address")
		}
	case "name": // only shown
		if utf8.RuneCountInString(value) > 100 || strings.ContainsFunc(value, unicode.IsControl) {
			return errors.New(name + " must be 100 characters or fewer, on one line")
		}
	case "private_key":
		var err error
		if p.key, err = readKey(value); err != nil {
			return errors.New(name + ` must be the .p8 key: PEM text, with line breaks or \n`)
		}
		return nil // not among the values: nothing fills it in
	default:
		if !onlyName.MatchString(value) {
			return errors.New(name + " must be only the name itself: no https:// and no /")
		}
	}
	// It is compared with what the ID token says, so another name for the same thing would shut everyone out.
	if facts.Claim != "" && !slices.Contains(facts.Any, value) && !uuid.MatchString(value) {
		return fmt.Errorf("%s must be %s, or the id: 32 lower-case letters and digits with dashes", name, strings.Join(facts.Any, ", "))
	}
	p.values[part] = value
	return nil
}

func readKey(text string) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(strings.ReplaceAll(text, `\n`, "\n")))
	if block == nil {
		return nil, errors.New("not PEM")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	key, ok := parsed.(*ecdsa.PrivateKey)
	if err != nil || !ok || key.Curve != elliptic.P256() {
		return nil, errors.New("not a P-256 key")
	}
	return key, nil
}

// isSafeAddress accepts https, or this machine while the app itself is on it. It may have a query.
func isSafeAddress(address string, https bool) bool {
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.Contains(address, "#") || !isPrintable(address) {
		return false
	}
	return u.Scheme == "https" || u.Scheme == "http" && !https && isThisMachine(u.Hostname())
}

// readTestProviders reads the address of one server that plays every provider. It lets anyone be
// anyone, so only on this machine, and never for an app on https.
func readTestProviders(env func(string) string, https bool) (string, error) {
	const name = "AUTH_TEST_PROVIDERS"
	address := env(name)
	if address == "" {
		return "", nil
	}
	if u, err := url.Parse(address); err != nil || (u.Scheme != "http" && u.Scheme != "https") || !isThisMachine(u.Hostname()) {
		return "", errors.New(name + " is only for tests, and must be an address on this machine")
	}
	if https {
		return "", errors.New(name + " is only for tests, and can't be used when AUTH_URL is https")
	}
	return strings.TrimSuffix(address, "/"), nil
}

// opens says whether an identity can still sign in: its id must be from the server or tenant that is set
// now, where that is a part of the id.
func (p *provider) opens(id string) bool {
	if len(p.UserID) < 2 {
		return true
	}
	parts := strings.Split(id, ":")
	for _, part := range p.Settings {
		value := p.values[part.name]
		place := slices.IndexFunc(p.UserID, func(path string) bool { return path == "settings."+part.name || path == part.value.Claim })
		if place < 0 || slices.Contains(part.value.Any, value) {
			continue
		}
		if place >= len(parts) || parts[place] != asPart(value) {
			return false
		}
	}
	return true
}

// provider returns the one with this id if it is on, and whether there is such a one at all.
func (a *Auth) provider(id string) (p *provider, known bool) {
	for _, one := range a.settings.providers {
		if one.id == id {
			return one, true
		}
	}
	return nil, slices.Contains(a.settings.known, id)
}

func (a *Auth) nameOf(id string) string {
	if p, _ := a.provider(id); p != nil {
		return p.Name
	}
	return id
}
