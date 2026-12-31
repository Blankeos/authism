import { expect, test } from "bun:test"
import { now, startApp } from "../lib/harness"

const app = await startApp()

test("a session trades for a five-minute token that another service can check", async () => {
  const { browser, id } = await app.member()
  const answer = await browser.post("/auth/token")
  const { token, expires_at } = answer.body
  app.secret(token)
  const [head, body, signature] = token.split(".")
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString())

  const keys = await app.browser().get("/auth/keys")
  expect(keys.headers.get("cache-control")).toBe("public, max-age=300")
  const [jwk] = keys.body.keys
  expect(jwk).toEqual({ kty: "OKP", crv: "Ed25519", x: expect.any(String), kid: expect.any(String), alg: "EdDSA", use: "sig" })
  const thumbprint = new Bun.CryptoHasher("sha256").update(`{"crv":"Ed25519","kty":"OKP","x":"${jwk.x}"}`).digest("base64url")
  expect(jwk.kid).toBe(thumbprint)
  expect(read(head)).toEqual({ alg: "EdDSA", typ: "JWT", kid: jwk.kid })
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, "Ed25519", false, ["verify"])
  expect(await crypto.subtle.verify("Ed25519", key, Buffer.from(signature, "base64url"), new TextEncoder().encode(`${head}.${body}`))).toBe(true)

  const claims = read(body)
  const session = (await browser.get("/auth/session")).body.session.id
  expect(claims).toEqual({ iss: app.origin, aud: "pretend-service", sub: id, sid: session, iat: claims.iat, exp: claims.iat + 300 })
  expect(expires_at).toBe(claims.exp)
  expect(Math.abs(claims.iat - now())).toBeLessThan(5)

  // It opens other services, never this one.
  const thief = app.browser()
  thief.jar.set("auth_session", token)
  expect(await thief.user()).toBeNull()
  const bearer = await app.browser().send("GET", "/auth/session", { headers: { authorization: `Bearer ${token}` } })
  expect(bearer.body.user).toBeNull()

  await browser.post("/auth/sign-out")
  expect((await browser.post("/auth/token")).status).toBe(401)
})
