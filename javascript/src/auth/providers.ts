// Talking to Google and GitHub. What to do with who comes back is in routes-providers.ts.
import { now } from "./db"
import { readAtMost } from "./http"
import { challengeOf } from "./secrets"
import { settings } from "./settings"
import { cleanName, readEmail } from "./words"

export type ProviderName = "google" | "github"
/** `email` is there only when the provider itself verified it. */
export type Person = { id: string; email: string | null; name: string | null }

type Going = { state: string; verifier: string; nonce: string }
type Back = { code: string; verifier: string; nonce: string }

export const isOn = (name: string): name is ProviderName =>
  (name === "google" && settings.google !== null) || (name === "github" && settings.github !== null)

const callbackUrl = (name: ProviderName) => `${settings.url}/auth/${name}/callback`

/** Where the browser goes to ask. */
export function authorizeUrl(name: ProviderName, { state, verifier, nonce }: Going): string {
  const client = settings[name]!
  const url = new URL(client.authorizeUrl)
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.id,
    redirect_uri: callbackUrl(name),
    state,
    code_challenge: challengeOf(verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
    ...(name === "google" ? { scope: "openid email profile", nonce } : { scope: "user:email" }),
  }).toString()
  return url.toString()
}

/** Who came back. Throws on any trouble. */
export const whoIs = (name: ProviderName, back: Back) => (name === "google" ? fromGoogle(back) : fromGitHub(back))

async function fromGoogle({ code, verifier, nonce }: Back): Promise<Person> {
  const google = settings.google!
  const { id_token } = await tradeCode("google", code, verifier)
  if (typeof id_token !== "string") throw new Error("no ID token")
  // It comes straight from Google over TLS, which OpenID Connect Core 3.1.3.7 accepts in place of
  // checking its signature. Never read one from anywhere else this way.
  const claims = JSON.parse(Buffer.from(id_token.split(".")[1] ?? "", "base64url").toString("utf8"))
  const audience = Array.isArray(claims.aud) && claims.aud.length === 1 ? claims.aud[0] : claims.aud
  const time = now()
  if (!google.issuers.includes(claims.iss)) throw new Error("wrong issuer")
  if (audience !== google.id) throw new Error("wrong audience")
  if (typeof claims.exp !== "number" || claims.exp <= time - 60) throw new Error("expired")
  if (typeof claims.iat !== "number" || claims.iat > time + 300) throw new Error("made in the future")
  if (claims.nonce !== nonce) throw new Error("wrong nonce")
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("no subject")
  return { id: claims.sub, email: claims.email_verified === true ? asEmail(claims.email) : null, name: cleanName(claims.name) }
}

async function fromGitHub({ code, verifier }: Back): Promise<Person> {
  const { access_token } = await tradeCode("github", code, verifier)
  if (typeof access_token !== "string" || !access_token) throw new Error("no access token")
  const ask = (path: string) =>
    fetchJson(settings.github!.apiUrl + path, {
      headers: { authorization: `Bearer ${access_token}`, accept: "application/vnd.github+json", "user-agent": "authism" },
    })
  const [user, emails] = await Promise.all([ask("/user"), ask("/user/emails")])
  if (!Number.isSafeInteger(user?.id) || !Array.isArray(emails)) throw new Error("unexpected answer")
  // The email in /user is only what someone shows on their profile.
  const main = emails.find((entry) => entry?.primary === true && entry.verified === true)
  return { id: String(user.id), email: asEmail(main?.email), name: cleanName(user.name) }
}

const asEmail = (value: unknown) => (typeof value === "string" ? readEmail(value) : null)

async function tradeCode(name: ProviderName, code: string, verifier: string) {
  const client = settings[name]!
  const answer = await fetchJson(client.tokenUrl, {
    method: "POST",
    headers: { accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: client.id,
      client_secret: client.secret,
      code,
      code_verifier: verifier,
      redirect_uri: callbackUrl(name),
    }),
  })
  if (typeof answer !== "object" || answer === null) throw new Error("unexpected answer")
  return answer
}

async function fetchJson(url: string, init: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(10_000) })
  if (res.status !== 200 || !res.body) throw new Error(`answered ${res.status}`)
  const bytes = await readAtMost(res.body, 1024 * 1024)
  if (!bytes) throw new Error("answered too much")
  return JSON.parse(new TextDecoder().decode(bytes))
}

export const nameOf = (provider: string) => (provider === "google" ? "Google" : "GitHub")
