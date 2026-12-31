package auth

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/v2"
	"net/http"
)

// The token add-on, for services that check a JWT themselves. Never accept one as a session.

func (a *Auth) postToken(w http.ResponseWriter, r *http.Request) error {
	who, err := a.needUser(w, r)
	if err != nil {
		return err
	}
	time := now()
	head, err := json.Marshal(map[string]string{"alg": "EdDSA", "typ": "JWT", "kid": a.keyID()})
	if err != nil {
		return err
	}
	claims, err := json.Marshal(map[string]any{
		"iss": a.settings.URL, "aud": a.settings.token.audience, "sub": who.user.id, "sid": who.session.ID,
		"iat": time, "exp": time + 5*minute,
	})
	if err != nil {
		return err
	}
	b64 := base64.RawURLEncoding
	signed := b64.EncodeToString(head) + "." + b64.EncodeToString(claims)
	signature := ed25519.Sign(a.key, []byte(signed))
	return answerJSON(w, 200, map[string]any{
		"token": signed + "." + b64.EncodeToString(signature), "expires_at": time + 5*minute,
	})
}

func (a *Auth) getKeys(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "public, max-age=300")
	return answerJSON(w, 200, map[string]any{"keys": []any{map[string]string{
		"kty": "OKP", "crv": "Ed25519", "x": a.publicKey(), "kid": a.keyID(), "alg": "EdDSA", "use": "sig",
	}}})
}

func (a *Auth) publicKey() string {
	return base64.RawURLEncoding.EncodeToString(a.key.Public().(ed25519.PublicKey))
}

// keyID is the key's RFC 7638 thumbprint: these fields, in this order, without spaces.
func (a *Auth) keyID() string {
	sum := sha256.Sum256([]byte(`{"crv":"Ed25519","kty":"OKP","x":"` + a.publicKey() + `"}`))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}
