//! The token add-on: trades a session for a five-minute JWT that another service can check.

use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use serde_json::{Value, json};

use super::{db::now, secrets, settings};

const SECONDS: i64 = 5 * 60;

pub struct Signer {
    key: Ed25519KeyPair,
    /// The public half.
    x: String,
    /// The key's RFC 7638 thumbprint.
    kid: String,
    issuer: String,
    audience: String,
}

impl Signer {
    pub fn new(token: &settings::Token, issuer: &str) -> Result<Self, String> {
        let key =
            Ed25519KeyPair::from_seed_unchecked(&token.seed).map_err(|_| "AUTH_TOKEN_KEY can't be used as a key")?;
        let x = BASE64_URL_SAFE_NO_PAD.encode(key.public_key());
        let kid =
            BASE64_URL_SAFE_NO_PAD.encode(secrets::sha256(&format!(r#"{{"crv":"Ed25519","kty":"OKP","x":"{x}"}}"#)));
        Ok(Signer { key, x, kid, issuer: issuer.to_owned(), audience: token.audience.clone() })
    }

    /// The token, and when it expires.
    pub fn sign(&self, user_id: &str, session_id: &str) -> (String, i64) {
        let now = now();
        let expires_at = now + SECONDS;
        let head = json!({ "alg": "EdDSA", "typ": "JWT", "kid": self.kid });
        let claims = json!({
            "iss": self.issuer, "aud": self.audience, "sub": user_id, "sid": session_id, "iat": now, "exp": expires_at,
        });
        let signed = unsigned(head, claims);
        let signature = BASE64_URL_SAFE_NO_PAD.encode(self.key.sign(signed.as_bytes()));
        (format!("{signed}.{signature}"), expires_at)
    }

    pub fn public_keys(&self) -> Value {
        json!({ "keys": [{ "kty": "OKP", "crv": "Ed25519", "x": self.x, "kid": self.kid, "alg": "EdDSA", "use": "sig" }] })
    }
}

/// The first two parts of a JWT: what gets signed.
pub fn unsigned(head: Value, claims: Value) -> String {
    let part = |value: Value| BASE64_URL_SAFE_NO_PAD.encode(value.to_string());
    format!("{}.{}", part(head), part(claims))
}
