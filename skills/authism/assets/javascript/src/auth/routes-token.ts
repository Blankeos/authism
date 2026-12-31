// Optional: trades a session for a five-minute JWT, for services that check one themselves.
import { Hono } from "hono"
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto"
import { now } from "./db"
import type { Env } from "./http"
import { needUser } from "./sessions"
import { settings } from "./settings"

export const tokenRoutes = new Hono<Env>()

if (settings.token) {
  const { seed, audience } = settings.token
  // The fixed bytes that turn a raw Ed25519 seed into PKCS #8 (RFC 8410).
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" })
  const { x } = createPublicKey(key).export({ format: "jwk" })
  const kid = createHash("sha256").update(JSON.stringify({ crv: "Ed25519", kty: "OKP", x })).digest("base64url")
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")

  tokenRoutes.post("/token", async (c) => {
    const { user, session } = await needUser(c)
    const time = now()
    const claims = { iss: settings.url, aud: audience, sub: user.id, sid: session.id, iat: time, exp: time + 300 }
    const body = `${encode({ alg: "EdDSA", typ: "JWT", kid })}.${encode(claims)}`
    return c.json({ token: `${body}.${sign(null, Buffer.from(body), key).toString("base64url")}`, expires_at: claims.exp })
  })

  tokenRoutes.get("/keys", (c) => {
    c.header("Cache-Control", "public, max-age=300")
    return c.json({ keys: [{ kty: "OKP", crv: "Ed25519", x, kid, alg: "EdDSA", use: "sig" }] })
  })
}
