package auth

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// told is everything a provider said, by where it said it: claims, token, user, callback, settings.
// It stays JSON until someone asks: through a float, two large ids could become the same one.
type told map[string]jsontext.Value

// look finds "user.data.0.id". A key may hold dots itself (user.https://slack.com/team_id), so the
// whole rest is tried as one key first. It returns nil for what isn't there.
func (t told) look(path string) jsontext.Value {
	key, rest, more := strings.Cut(path, ".")
	if !more {
		return t[key]
	}
	return lookIn(t[key], rest)
}

func lookIn(value jsontext.Value, path string) jsontext.Value {
	if len(value) == 0 {
		return nil
	}
	key, rest, more := strings.Cut(path, ".")
	var next jsontext.Value
	switch value.Kind() {
	case '{':
		var object map[string]jsontext.Value
		if json.Unmarshal(value, &object, halfEmoji) != nil {
			return nil
		}
		if whole, ok := object[path]; ok {
			return whole
		}
		next = object[key]
	case '[':
		var list []jsontext.Value
		i, err := strconv.ParseUint(key, 10, 31)
		if json.Unmarshal(value, &list, halfEmoji) != nil || err != nil || int(i) >= len(list) {
			return nil
		}
		next = list[i]
	default:
		return nil
	}
	if !more {
		return next
	}
	return lookIn(next, rest)
}

func (t told) text(path string) string { return asText(t.look(path)) }

// asText returns "" for anything that isn't a text.
func asText(value jsontext.Value) string {
	var text string
	if len(value) == 0 || value.Kind() != '"' || json.Unmarshal(value, &text, halfEmoji) != nil {
		return ""
	}
	return text
}

func toJSON(value any) jsontext.Value {
	body, err := json.Marshal(value, halfEmoji)
	if err != nil {
		return nil
	}
	return body
}

// holds is one check of the data file.
func (t told) holds(c check) bool {
	for _, one := range c.Any {
		if t.holds(one) {
			return true
		}
	}
	if c.Any != nil {
		return false
	}
	value := t.look(c.Path)
	if c.Is != nil {
		return isOneOf(value, c.Is)
	}
	return asText(value) != "" && strings.HasSuffix(strings.ToLower(asText(value)), c.Ends)
}

// isOneOf compares type and value: the word "true" is not true.
func isOneOf(value jsontext.Value, wanted []jsontext.Value) bool {
	for _, one := range wanted {
		if len(value) == 0 || value.Kind() != one.Kind() {
			continue
		}
		if string(value) == string(one) || value.Kind() == '"' && asText(value) == asText(one) {
			return true
		}
	}
	return false
}

// id reads the permanent id: a text or a whole number. Several parts when one alone is unique only
// inside a team or on one server, written so that no two lists look the same.
func (t told) id(paths []string) (string, error) {
	var parts []string
	for _, path := range paths {
		value := t.look(path)
		part := asText(value)
		if _, err := strconv.ParseInt(string(value), 10, 64); err == nil {
			part = string(value)
		}
		// U+FFFD stands for something we couldn't read, and two of those are not one person.
		if part == "" || strings.ContainsAny(part, "\x00\uFFFD") || utf8.RuneCountInString(part) > 255 {
			return "", errors.New("no permanent id")
		}
		if len(paths) > 1 {
			part = asPart(part)
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, ":"), nil
}

func asPart(text string) string { return strings.NewReplacer("%", "%25", ":", "%3A").Replace(text) }

var pathPlace = regexp.MustCompile(`\{([a-z_.]+)\}`)

// fill puts what was told where the data file says {claims.tid}. A missing one is an error.
func (t told) fill(text string, write func(string) string) (string, error) {
	var missing error
	filled := pathPlace.ReplaceAllStringFunc(text, func(found string) string {
		value := t.text(found[1 : len(found)-1])
		if value == "" {
			missing = errors.New("there is no " + found)
		}
		return write(value)
	})
	return filled, missing
}

func asItIs(value string) string { return value }

// escape makes one piece of an address. %20 and not +: some read a plus sign as part of the scope.
func escape(value string) string { return strings.ReplaceAll(url.QueryEscape(value), "+", "%20") }

func escapeAll(values map[string]string) string {
	q := url.Values{}
	for name, value := range values {
		q.Set(name, value)
	}
	return strings.ReplaceAll(q.Encode(), "+", "%20")
}
