package auth

// facts is all the engine knows about a provider. Adding one adds facts, not code.
type facts struct {
	name, label            string // name is also in our addresses and, in capitals, in the settings
	authorizeURL, tokenURL string
	scope                  string
	extra                  map[string]string // more parameters for authorizeURL

	// With OpenID Connect the ID token says who it is, and one of these must have issued it.
	issuers []string
	// Without it, the provider's API does.
	user   *userFacts
	emails *emailFacts

	// For tests: the setting that names a pretend provider, and the start of the addresses it
	// replaces. An issuer's is "", because there the paths change too.
	pretend map[string]string
}

// userFacts says where a provider's API describes the person, and what it calls things.
type userFacts struct{ url, id, name string }

// emailFacts describes a list of someone's addresses. Only a primary and verified one counts:
// the address on a profile proves nothing.
type emailFacts struct{ url, email, primary, verified string }

var knownProviders = []facts{
	{
		name: "google", label: "Google",
		authorizeURL: "https://accounts.google.com/o/oauth2/v2/auth",
		tokenURL:     "https://oauth2.googleapis.com/token",
		scope:        "openid email profile",
		extra:        map[string]string{"prompt": "select_account"},
		issuers:      []string{"https://accounts.google.com", "accounts.google.com"},
		pretend:      map[string]string{"GOOGLE_ISSUER": ""},
	},
	{
		name: "github", label: "GitHub",
		authorizeURL: "https://github.com/login/oauth/authorize",
		tokenURL:     "https://github.com/login/oauth/access_token",
		scope:        "user:email",
		extra:        map[string]string{"prompt": "select_account"},
		user:         &userFacts{url: "https://api.github.com/user", id: "id", name: "name"},
		emails:       &emailFacts{url: "https://api.github.com/user/emails", email: "email", primary: "primary", verified: "verified"},
		pretend:      map[string]string{"GITHUB_URL": "https://github.com/", "GITHUB_API_URL": "https://api.github.com/"},
	},
}
