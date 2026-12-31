package auth

import (
	"bufio"
	"bytes"
	_ "embed"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

// readEmail returns the one spelling of an address, or false when it isn't one. ASCII only:
// Unicode case rules turn some look-alikes into ordinary letters.
func readEmail(typed string) (string, bool) {
	email := strings.Map(func(r rune) rune {
		if 'A' <= r && r <= 'Z' {
			return r + 'a' - 'A'
		}
		return r
	}, strings.TrimSpace(typed))
	if len(email) > 254 || !isPrintable(email) || strings.ContainsAny(email, "\"<>,;:\\()") {
		return "", false
	}
	name, domain, found := strings.Cut(email, "@")
	if !found || name == "" || strings.Contains(domain, "@") {
		return "", false
	}
	if !strings.Contains(domain, ".") || strings.HasPrefix(domain, ".") || strings.HasSuffix(domain, ".") {
		return "", false
	}
	return email, true
}

//go:embed common-passwords.txt
var commonPasswordFile []byte

type commonPasswords map[string]struct{}

func readCommonPasswords(list []byte) commonPasswords {
	common := make(commonPasswords, bytes.Count(list, []byte("\n")))
	for lines := bufio.NewScanner(bytes.NewReader(list)); lines.Scan(); {
		if word := lines.Text(); word != "" {
			common[word] = struct{}{}
		}
	}
	return common
}

func (common commonPasswords) isWeak(password, email string) bool {
	if utf8.RuneCountInString(password) < 8 || len(password) > 1024 {
		return true
	}
	lower := strings.ToLower(password)
	if _, found := common[lower]; found {
		return true
	}
	if name, _, _ := strings.Cut(email, "@"); lower == email || lower == name {
		return true
	}
	different := map[rune]struct{}{}
	for _, r := range password {
		different[r] = struct{}{}
	}
	return len(different) < 5
}

// readName checks a name someone typed. Leaving it out is fine.
func readName(typed *string) (*string, error) {
	if typed == nil {
		return nil, nil
	}
	name := strings.TrimSpace(*typed)
	if n := utf8.RuneCountInString(name); n < 1 || n > 100 || strings.ContainsFunc(name, unicode.IsControl) {
		return nil, badRequest()
	}
	return &name, nil
}

// fitName makes a provider's name fit instead of refusing it.
func fitName(given string) *string {
	name := strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, given))
	name = strings.TrimSpace(cut(name, 100))
	if name == "" {
		return nil
	}
	return &name
}

// fitPicture keeps only what is safe in an <img>.
func fitPicture(address string) *string {
	u, err := url.Parse(address)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return nil
	}
	address = u.String()
	if len(address) > 2048 || !isPrintable(address) || strings.ContainsAny(address, "\"'<>\\`") {
		return nil
	}
	return &address
}

// cut keeps the first characters of s. Bytes that aren't UTF-8 become U+FFFD, one each.
func cut(s string, most int) string {
	runes := []rune(s)
	return string(runes[:min(len(runes), most)])
}
