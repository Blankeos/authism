package auth

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
)

// discovery keeps the addresses of a provider that is named by its issuer.
type discovery struct {
	mu     sync.Mutex
	known  *provider // with its addresses, once we have them
	at     int64
	asking *question // while there is one under way
}

type question struct {
	done  chan struct{} // closed when the other two are set
	found *provider
	err   error
}

// ready returns the provider with its addresses. Whoever comes while the issuer is being asked waits for
// the same answer, and a failure isn't kept. After a day it is asked again on the side: nobody waits for
// that, and trouble there changes nothing.
func (a *Auth) ready(ctx context.Context, p *provider) (*provider, error) {
	if !p.Discover {
		return p, nil
	}
	d := p.discovery
	d.mu.Lock()
	known := d.known
	if known != nil && d.at > now()-day {
		d.mu.Unlock()
		return known, nil
	}
	asked := d.asking
	if asked == nil {
		asked = &question{done: make(chan struct{})}
		d.asking = asked
		go func() {
			asked.found, asked.err = a.discover(a.ctx, p) // not the visitor's context: others wait too
			d.mu.Lock()
			d.asking = nil
			if asked.err == nil {
				d.known, d.at = asked.found, now()
			}
			d.mu.Unlock()
			close(asked.done)
			if known != nil {
				report("the "+p.id+" discovery document is an old one", asked.err)
			}
		}()
	}
	d.mu.Unlock()
	if known != nil {
		return known, nil
	}
	select {
	case <-asked.done:
		return asked.found, asked.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (a *Auth) discover(ctx context.Context, p *provider) (*provider, error) {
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
		Issuer      string         `json:"issuer"`
		Authorize   string         `json:"authorization_endpoint"`
		Token       string         `json:"token_endpoint"`
		User        *string        `json:"userinfo_endpoint"`
		AuthMethods jsontext.Value `json:"token_endpoint_auth_methods_supported"`
	}
	if json.Unmarshal(body, &document, halfEmoji) != nil {
		return nil, errors.New("a discovery document we can't read")
	}
	if document.Issuer != issuer {
		return nil, errors.New("the discovery document is another issuer's")
	}
	found := *p
	found.Authorize, found.Token, found.Requests, found.TokenAuth = document.Authorize, document.Token, nil, "basic"
	addresses := []string{document.Authorize, document.Token}
	if document.User != nil {
		found.Requests = inOrder[requestFacts]{{"user", requestFacts{URL: *document.User}}}
		addresses = append(addresses, *document.User)
	}
	for _, address := range addresses {
		if !isSafeAddress(address, a.settings.https()) {
			return nil, errors.New("the discovery document has an address we can't use")
		}
	}
	var methods []string
	if json.Unmarshal(document.AuthMethods, &methods) == nil && slices.Contains(methods, "client_secret_post") {
		found.TokenAuth = ""
	}
	return &found, nil
}
