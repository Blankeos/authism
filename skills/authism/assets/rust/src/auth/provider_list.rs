//! The providers, as data. One more that works like these is one more entry here, and no code.

pub struct Provider {
    /// In paths and in the database, so it never changes.
    pub name: &'static str,
    /// As people know it.
    pub label: &'static str,
    /// The variables that turn it on.
    pub id_var: &'static str,
    pub secret_var: &'static str,
    pub authorize_url: Address,
    pub token_url: Address,
    pub scope: &'static str,
    /// What else goes into the address the browser is sent to.
    pub params: &'static [(&'static str, &'static str)],
    pub who: Who,
}

impl Provider {
    pub fn pretend_vars(&self) -> impl Iterator<Item = &'static str> {
        let (one, other) = match &self.who {
            Who::IdToken { issuer, .. } => (issuer, issuer),
            Who::Profile { url, emails_url, .. } => (url, emails_url),
        };
        [&self.authorize_url, &self.token_url, one, other].map(|address| address.pretend.0).into_iter()
    }
}

/// How to learn who came back.
pub enum Who {
    /// OpenID Connect: the ID token that comes with the access token says it.
    IdToken {
        issuer: Address,
        /// Another way the same issuer writes its name.
        also: &'static [&'static str],
    },
    /// Plain OAuth: ask its API. The fields are JSON pointers.
    Profile {
        url: Address,
        id: &'static str,
        name: &'static str,
        /// A list of `{ email, primary, verified }`. The profile's own email proves nothing.
        emails_url: Address,
    },
}

pub struct Address {
    pub real: &'static str,
    /// For tests: a variable with a pretend provider on this machine, and the path there.
    pub pretend: (&'static str, &'static str),
}

pub static PROVIDERS: &[Provider] = &[
    Provider {
        name: "google",
        label: "Google",
        id_var: "GOOGLE_CLIENT_ID",
        secret_var: "GOOGLE_CLIENT_SECRET",
        authorize_url: Address {
            real: "https://accounts.google.com/o/oauth2/v2/auth",
            pretend: ("GOOGLE_ISSUER", "/authorize"),
        },
        token_url: Address { real: "https://oauth2.googleapis.com/token", pretend: ("GOOGLE_ISSUER", "/token") },
        scope: "openid email profile",
        params: &[("prompt", "select_account")],
        who: Who::IdToken {
            issuer: Address { real: "https://accounts.google.com", pretend: ("GOOGLE_ISSUER", "") },
            also: &["accounts.google.com"],
        },
    },
    Provider {
        name: "github",
        label: "GitHub",
        id_var: "GITHUB_CLIENT_ID",
        secret_var: "GITHUB_CLIENT_SECRET",
        authorize_url: Address {
            real: "https://github.com/login/oauth/authorize",
            pretend: ("GITHUB_URL", "/login/oauth/authorize"),
        },
        token_url: Address {
            real: "https://github.com/login/oauth/access_token",
            pretend: ("GITHUB_URL", "/login/oauth/access_token"),
        },
        scope: "user:email",
        params: &[("prompt", "select_account")],
        who: Who::Profile {
            url: Address { real: "https://api.github.com/user", pretend: ("GITHUB_API_URL", "/user") },
            id: "/id",
            name: "/name",
            emails_url: Address {
                real: "https://api.github.com/user/emails",
                pretend: ("GITHUB_API_URL", "/user/emails"),
            },
        },
    },
];
