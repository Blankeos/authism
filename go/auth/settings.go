package auth

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net/mail"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Settings are read once, when the server starts. Half a setting is an error that names it, and
// no error ever holds a value: some are secrets.
type Settings struct {
	DatabaseURL    string
	URL            string // where people open the app: an origin
	TrustedProxies int

	confirm       string      // "on", "off" or "terminal"
	providers     []*provider // the ones that are on, in the order of the file
	known         []string    // every one there is
	testProviders string      // plays them all, in a test
	linkByEmail   bool        // whether a proven email opens the account that has it
	smtp          *smtpSettings
	token         *tokenSettings
	codeKey       []byte   // nil without codes
	appURLs       []string // where a phone app may be sent back to
	organizations bool
}

type smtpSettings struct {
	host, port, tls string
	user, password  string
	from            *mail.Address
}

type tokenSettings struct {
	seed     []byte
	audience string
}

// MustConfirm says whether an account needs a proven email before anyone gets in.
func (s *Settings) MustConfirm() bool { return s.confirm != "off" }

// Organizations says whether level 2 is on. Its tables must be there then.
func (s *Settings) Organizations() bool { return s.organizations }

func (s *Settings) hasMail() bool { return s.smtp != nil || s.confirm == "terminal" }

func (s *Settings) https() bool { return strings.HasPrefix(s.URL, "https:") }

// ReadSettings reads the environment, usually with os.Getenv. An empty value counts
// as not set, and spaces around one are not part of it.
func ReadSettings(getenv func(string) string) (*Settings, error) {
	env := func(name string) string { return strings.TrimSpace(getenv(name)) }
	s := &Settings{DatabaseURL: env("DATABASE_URL")}
	if err := checkDatabaseURL(s.DatabaseURL); err != nil {
		return nil, err
	}

	s.confirm = or(env("AUTH_CONFIRM_EMAIL"), "on")
	if s.confirm != "on" && s.confirm != "off" && s.confirm != "terminal" {
		return nil, errors.New("AUTH_CONFIRM_EMAIL must be on, off or terminal")
	}

	if s.confirm == "on" && env("SMTP_HOST") == "" {
		return nil, errors.New("SMTP_HOST is not set, so nobody could confirm their email. " +
			"Set up mail, or set AUTH_CONFIRM_EMAIL=off to let people in without confirming")
	}
	var err error
	if s.smtp, err = readSMTP(env); err != nil {
		return nil, err
	}
	if s.URL, err = readURL(env, s.smtp != nil); err != nil {
		return nil, err
	}
	if s.providers, s.known, err = readProviders(env, s.https()); err != nil {
		return nil, err
	}
	if len(s.providers) > 0 && env("AUTH_URL") == "" {
		return nil, errors.New("AUTH_URL is not set, but " + s.providers[0].Name + " is")
	}
	if s.testProviders, err = readTestProviders(env, s.https()); err != nil {
		return nil, err
	}
	link := or(env("AUTH_LINK_BY_EMAIL"), "on")
	if link != "on" && link != "off" {
		return nil, errors.New("AUTH_LINK_BY_EMAIL must be on or off")
	}
	s.linkByEmail = link == "on"

	if s.confirm == "terminal" && (s.https() || s.smtp != nil) {
		return nil, errors.New("AUTH_CONFIRM_EMAIL=terminal prints mails, so it is only for your own machine: " +
			"not with an https AUTH_URL, and not with SMTP_HOST")
	}

	for _, name := range []string{"SMTP_PORT", "SMTP_TLS", "SMTP_USER", "SMTP_PASSWORD"} {
		if env(name) != "" && s.smtp == nil {
			return nil, errors.New("SMTP_HOST is not set, but " + name + " is")
		}
	}

	if value := env("AUTH_TRUSTED_PROXIES"); value != "" {
		n, err := strconv.ParseUint(value, 10, 16)
		if err != nil {
			return nil, errors.New("AUTH_TRUSTED_PROXIES must be a whole number from 0 up")
		}
		s.TrustedProxies = int(n)
	}
	if s.token, err = readToken(env); err != nil {
		return nil, err
	}
	if s.codeKey, err = readKey32(env, "AUTH_CODE_KEY"); err != nil {
		return nil, err
	}
	if s.codeKey != nil && !s.hasMail() {
		return nil, errors.New("SMTP_HOST is not set, but AUTH_CODE_KEY is: codes go out by mail")
	}
	if s.appURLs, err = readAppURLs(env, s.URL); err != nil {
		return nil, err
	}
	organizations := or(env("AUTH_ORGANIZATIONS"), "off")
	if organizations != "on" && organizations != "off" {
		return nil, errors.New("AUTH_ORGANIZATIONS must be on or off")
	}
	s.organizations = organizations == "on"
	return s, nil
}

// checkDatabaseURL refuses addresses that would be read as something else, such as one with a "/"
// in its password: the driver would then print part of that password as a host or a name.
func checkDatabaseURL(value string) error {
	if value == "" {
		return errors.New("DATABASE_URL is not set")
	}
	if path, ok := strings.CutPrefix(value, "file:"); ok {
		if file, _, _ := strings.Cut(path, "?"); file == "" {
			return errors.New("DATABASE_URL names no file")
		}
		return nil
	}
	bad := errors.New("DATABASE_URL must be postgres://user:password@host/name or file:path, " +
		"with any / ? # @ in the password percent-encoded")
	u, err := url.Parse(value)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") {
		return bad
	}
	if u.Hostname() == "" && !u.Query().Has("host") {
		return bad
	}
	name := strings.TrimPrefix(u.EscapedPath(), "/")
	if strings.ContainsAny(name, "/@") || strings.Contains(u.RawQuery, "@") || strings.Contains(value, "#") {
		return bad
	}
	return nil
}

func readURL(env func(string) string, needed bool) (string, error) {
	value := env("AUTH_URL")
	if value == "" {
		if needed {
			return "", errors.New("AUTH_URL is not set")
		}
		return "http://localhost:" + or(env("PORT"), "3000"), nil
	}
	// It is compared with the Origin header, so it must be spelled exactly as browsers do.
	bad := errors.New("AUTH_URL must be an origin as a browser writes it, such as https://app.example.com: no path, no slash at the end")
	u, err := url.Parse(value)
	if err != nil || u.Host == "" || value != u.Scheme+"://"+strings.ToLower(u.Host) || !isPrintable(u.Host) || strings.HasSuffix(u.Host, ":") {
		return "", bad
	}
	if port := u.Port(); (u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80") {
		return "", bad
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", bad
	}
	if u.Scheme == "http" && !isThisMachine(u.Hostname()) {
		return "", errors.New("AUTH_URL must be https, except on localhost")
	}
	return value, nil
}

func readSMTP(env func(string) string) (*smtpSettings, error) {
	host, from, err := pair(env, "SMTP_HOST", "SMTP_FROM")
	if err != nil || host == "" {
		return nil, err
	}
	s := &smtpSettings{host: strings.Trim(host, "[]"), tls: or(env("SMTP_TLS"), "starttls")}
	switch s.tls {
	case "starttls", "none":
		s.port = "587"
	case "tls":
		s.port = "465"
	default:
		return nil, errors.New("SMTP_TLS must be starttls, tls or none")
	}
	if s.tls == "none" && !isThisMachine(host) {
		return nil, errors.New("SMTP_TLS=none is only for a mail server on this machine")
	}
	if port := env("SMTP_PORT"); port != "" {
		if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
			return nil, errors.New("SMTP_PORT must be a port number")
		}
		s.port = port
	}
	if s.from, err = mail.ParseAddress(from); err != nil {
		return nil, errors.New("SMTP_FROM must be an address, or Name <address>")
	}
	s.user, s.password, err = pair(env, "SMTP_USER", "SMTP_PASSWORD")
	return s, err
}

func readToken(env func(string) string) (*tokenSettings, error) {
	key, audience, err := pair(env, "AUTH_TOKEN_KEY", "AUTH_TOKEN_AUDIENCE")
	if err != nil || key == "" {
		return nil, err
	}
	seed, err := readKey32(env, "AUTH_TOKEN_KEY")
	if err != nil {
		return nil, err
	}
	return &tokenSettings{seed, audience}, nil
}

// readKey32 returns nil when it isn't set.
func readKey32(env func(string) string, name string) ([]byte, error) {
	value := env(name)
	if value == "" {
		return nil, nil
	}
	key, err := base64.StdEncoding.Strict().DecodeString(value)
	if err != nil || len(key) != 32 {
		return nil, errors.New(name + " must be 32 bytes in base64: openssl rand -base64 32")
	}
	return key, nil
}

// An https address, or a scheme that has a dot in it: without one, any app could have taken it.
var goodAppURL = regexp.MustCompile(`^(https://[a-z0-9.-]+(:[0-9]+)?/|[a-z][a-z0-9+-]*\.[a-z0-9+.-]*:/)[!-~]*$`)

// isOn compares with AUTH_URL. A dot at the end of a host names the same one, and :0443 is the port 443.
func isOn(own, host string, port int) bool {
	u, err := url.Parse(own)
	if err != nil || u.Scheme != "https" {
		return false
	}
	ownPort, err := strconv.Atoi(or(u.Port(), "443"))
	return err == nil && ownPort == port && strings.TrimRight(u.Hostname(), ".") == strings.TrimRight(host, ".")
}

// readAppURLs returns whole addresses, which are compared letter by letter. None is on this site: a script in
// one of its pages could read there what comes back.
func readAppURLs(env func(string) string, own string) ([]string, error) {
	var all []string
	for one := range strings.SplitSeq(env("AUTH_APP_URLS"), ",") {
		if one = strings.TrimSpace(one); one == "" {
			continue
		}
		bad := errors.New("AUTH_APP_URLS must be whole addresses with commas between them, like " +
			"https://phone.example.com/signed-in or com.example.app:/signed-in, without ? # * @")
		u, err := url.Parse(one)
		if err != nil || !goodAppURL.MatchString(one) || strings.ContainsAny(one, `?#*@\`) {
			return nil, bad
		}
		port, err := strconv.Atoi(or(u.Port(), "443"))
		if err != nil || port < 1 || port > 65535 {
			return nil, bad
		}
		if isOn(own, u.Hostname(), port) {
			return nil, errors.New("AUTH_APP_URLS must not be on the address of AUTH_URL: a script there could read " +
				"what comes back. Give the app a host of its own")
		}
		all = append(all, one)
	}
	return all, nil
}

// pair reads two settings that only make sense together.
func pair(env func(string) string, a, b string) (string, string, error) {
	x, y := env(a), env(b)
	if x == "" && y != "" {
		return "", "", fmt.Errorf("%s is not set, but %s is", a, b)
	}
	if y == "" && x != "" {
		return "", "", fmt.Errorf("%s is not set, but %s is", b, a)
	}
	return x, y, nil
}

func isThisMachine(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"
}

func isPrintable(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return r <= ' ' || r > '~' }) < 0
}

func or(value, otherwise string) string {
	if value == "" {
		return otherwise
	}
	return value
}
