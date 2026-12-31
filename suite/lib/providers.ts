// Pretend Google and GitHub. As strict as the real ones about the code, the secret, the callback
// address and PKCE, and able to lie in all the ways an attacker would like.

export type Person = {
  /** The permanent id. */
  id: string
  email?: string
  /** Default true. */
  verified?: boolean
  name?: string
  /** Google: change or remove (undefined) claims of the ID token. */
  claims?: Record<string, unknown>
  /** GitHub: what /user/emails answers instead of the one address. */
  emails?: { email: string; primary: boolean; verified: boolean }[]
  /** GitHub: the address on the public profile, which proves nothing. */
  publicEmail?: string
}

type Grant = { person: Person; clientId: string; challenge: string; redirectUri: string; nonce: string }

export const CLIENTS = {
  google: { id: "google-client", secret: "google-secret-0123456789" },
  github: { id: "github-client", secret: "github-secret-0123456789" },
}

const b64 = (data: ArrayBuffer | string) => Buffer.from(data as string).toString("base64url")

export class Providers {
  url = ""
  /** What the token endpoints do: the usual, or trouble. */
  trouble: "none" | "broken" | "huge" | "redirect" = "none"
  private codes = new Map<string, Grant>()
  private tokens = new Map<string, Person>()
  private server?: ReturnType<typeof Bun.serve>
  private key!: CryptoKeyPair

  async start(port = 0) {
    this.key = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair
    this.server = Bun.serve({ port, hostname: "127.0.0.1", fetch: (req) => this.answer(req) })
    this.url = `http://127.0.0.1:${this.server.port}`
    return this
  }

  stop() {
    this.server?.stop(true)
  }

  /** What happens at the provider when `person` agrees: the address their browser goes back to. */
  approve(authorizeUrl: string, person: Person): string {
    const q = new URL(authorizeUrl).searchParams
    const code = crypto.randomUUID()
    this.codes.set(code, {
      person,
      clientId: q.get("client_id") ?? "",
      challenge: q.get("code_challenge") ?? "",
      redirectUri: q.get("redirect_uri") ?? "",
      nonce: q.get("nonce") ?? "",
    })
    const back = new URL(q.get("redirect_uri") ?? "")
    back.searchParams.set("code", code)
    back.searchParams.set("state", q.get("state") ?? "")
    return back.toString()
  }

  private async answer(req: Request): Promise<Response> {
    const { pathname } = new URL(req.url)
    if (pathname === "/.well-known/openid-configuration")
      return Response.json({
        issuer: this.url,
        authorization_endpoint: `${this.url}/authorize`,
        token_endpoint: `${this.url}/token`,
        jwks_uri: `${this.url}/keys`,
      })
    if (pathname === "/keys") {
      const { kty, n, e } = await crypto.subtle.exportKey("jwk", this.key.publicKey)
      return Response.json({ keys: [{ kty, n, e, kid: "one", alg: "RS256", use: "sig" }] })
    }
    if (pathname === "/token" || pathname === "/login/oauth/access_token") {
      if (this.trouble === "broken") return new Response("<h1>Oops</h1>", { status: 502 })
      if (this.trouble === "redirect") return Response.redirect(`${this.url}/keys`, 307)
      if (this.trouble === "huge") return new Response(`{"x":"${"a".repeat(3 << 20)}"}`)
      return this.trade(req, pathname === "/token" ? "google" : "github")
    }
    const person = this.tokens.get(/^(?:Bearer|token) (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "")
    if (!person) return Response.json({ message: "Bad credentials" }, { status: 401 })
    if (pathname === "/api/user")
      return Response.json({ id: Number(person.id), login: "someone", name: person.name ?? null, email: person.publicEmail ?? null })
    if (pathname === "/api/user/emails")
      return Response.json(person.emails ?? [{ email: person.email, primary: true, verified: person.verified ?? true }])
    return new Response("?", { status: 404 })
  }

  private async trade(req: Request, provider: "google" | "github"): Promise<Response> {
    const refuse = (error: string) => Response.json({ error }, { status: provider === "google" ? 400 : 200 })
    const type = req.headers.get("content-type") ?? ""
    const form = type.includes("json")
      ? new URLSearchParams((await req.json()) as Record<string, string>)
      : new URLSearchParams(await req.text())
    const basic = /^Basic (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]
    const [id, secret] = basic
      ? Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent)
      : [form.get("client_id"), form.get("client_secret")]
    if (id !== CLIENTS[provider].id || secret !== CLIENTS[provider].secret) return refuse("invalid_client")

    const code = form.get("code") ?? ""
    const grant = this.codes.get(code)
    this.codes.delete(code)
    if (!grant || grant.clientId !== id || grant.redirectUri !== form.get("redirect_uri")) return refuse("invalid_grant")
    const verifier = new TextEncoder().encode(form.get("code_verifier") ?? "")
    if (!grant.challenge || b64(await crypto.subtle.digest("SHA-256", verifier)) !== grant.challenge)
      return refuse("invalid_grant")

    const token = crypto.randomUUID()
    this.tokens.set(token, grant.person)
    const answer = { access_token: token, token_type: "bearer", scope: "" }
    return Response.json(provider === "github" ? answer : { ...answer, id_token: await this.idToken(grant) })
  }

  private async idToken({ person, clientId, nonce }: Grant) {
    const now = Math.floor(Date.now() / 1000)
    const claims = {
      iss: this.url, aud: clientId, azp: clientId, sub: person.id, nonce, iat: now, exp: now + 3600,
      email: person.email, email_verified: person.verified ?? true, name: person.name, ...person.claims,
    }
    const body = `${b64(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "one" }))}.${b64(JSON.stringify(claims))}`
    return `${body}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", this.key.privateKey, new TextEncoder().encode(body)))}`
  }
}
