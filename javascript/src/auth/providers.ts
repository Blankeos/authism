// Talking to providers. What each one needs is in data/providers.json; this only follows it, and has
// no code of its own for any of them. What to do with who comes back is in routes-providers.ts.
import { createPrivateKey, sign } from "node:crypto"
import { now } from "./db"
import { readAtMost, report } from "./http"
import { challengeOf } from "./secrets"
import { type Check, type Client, type Request, atProvider, clients, settings } from "./settings"
import { cleanName, cleanPicture, readEmail } from "./words"

/**
 * `email` is there only when the provider's word for it is good enough to open an account that has it.
 * `claimed` is an address nobody proved: never store or trust it.
 */
export type Person = { id: string; email: string | null; claimed: string | null; name: string | null; picture: string | null }

type Going = { state: string; verifier: string; nonce: string }
type Back = { code: string; verifier: string; nonce: string; query: Record<string, string> }
/** Everything a provider told us, by where it said it: `claims.sub`, `user.data.id`, `token.openid`. */
type Told = Record<string, any>

export const isOn = (name: string) => clients.has(name)
export const nameOf = (name: string) => clients.get(name)?.name ?? name
export const postsBack = (name: string) => clients.get(name)?.form_post === true
/** Whether this `error` in the callback is the person saying no. */
export const isCancel = (name: string, error: string) => error === "access_denied" || clients.get(name)?.cancelled?.includes(error) === true
/** What it adds to the callback besides the code, and we need. */
export const extras = (name: string) => clients.get(name)?.callback ?? []

const callbackUrl = (name: string) => `${settings.url}/auth/sign-in/${name}/callback`

/** Where the browser goes to ask. */
export async function authorizeUrl(name: string, { state, verifier, nonce }: Going): Promise<string> {
  const client = await ready(name)
  const url = new URL(atProvider(client.authorize))
  const query: Record<string, string> = {
    ...Object.fromEntries(url.searchParams),
    response_type: "code",
    [client.client_params?.[0] ?? "client_id"]: client.id,
    redirect_uri: callbackUrl(name),
    state,
    ...(client.scope && { scope: client.scope }),
    ...(client.pkce && { code_challenge: challengeOf(verifier), code_challenge_method: "S256" }),
    ...(client.nonce && { nonce }),
    ...(client.form_post && { response_mode: "form_post" }),
    ...client.params,
  }
  // %20 and not +: a few providers read a plus sign as part of the scope.
  url.search = new URLSearchParams(query).toString().replaceAll("+", "%20")
  if (client.fragment) url.hash = client.fragment
  return url.toString()
}

/** Who came back. Throws on any trouble. */
export async function whoIs(name: string, { code, verifier, nonce, query }: Back): Promise<Person> {
  // Each request may take 10 seconds, and all of them together 25: a person is waiting. That includes the
  // discovery document, which a server that was just started asks for only now.
  const late = AbortSignal.timeout(25_000)
  const client = await ready(name)
  const told: Told = { settings: client.values, callback: query, token: await tradeCode(name, client, code, verifier, query, late) }
  if (client.issuer) told.claims = readIdToken(client, told.token.id_token, nonce)
  for (const [part, request] of Object.entries(client.requests ?? {})) told[part] = await ask(client, request, told, late)
  if (client.discover) told.user ??= told.claims // It has no address to ask at, so the ID token says it all.
  // Two answers about two people would let one borrow the other's email.
  if (told.claims && told.user?.sub !== undefined && told.user.sub !== told.claims.sub) throw new Error("the answers are about two people")

  const email = asEmail(look(told, client.email))
  const verified = Boolean(client.verified?.every((check) => holds(told, check)))
  return {
    id: readId(told, client.user_id),
    email: verified ? email : null,
    claimed: verified ? null : email,
    name: cleanName([client.display_name].flat().map((path) => look(told, path)).filter((part) => typeof part === "string").join(" ")),
    picture: cleanPicture(client.picture?.includes("{") ? address(client.picture, told) : look(told, client.picture)),
  }
}

/**
 * `user.data.id` in what was told. A key may hold dots itself (`user.https://slack.com/team_id`), so the
 * whole rest is tried as one key first. Only what is really there, never what every object has.
 */
function look(told: unknown, path: string | null | undefined): unknown {
  if (!path || typeof told !== "object" || told === null) return undefined
  if (Object.hasOwn(told, path)) return (told as Told)[path]
  const dot = path.indexOf(".")
  return dot < 0 ? undefined : look((told as Told)[path.slice(0, dot)], path.slice(dot + 1))
}

/** Broken text was read as U+FFFD, which would make one person of many. Several parts when one alone is unique only inside a team, or at one server. Written so that no two lists look the same. */
function readId(told: Told, paths: string | string[]): string {
  const parts = [paths].flat().map((path) => {
    const value = look(told, path)
    if (typeof value === "string" ? !value || value.length > 255 || value.includes("\0") || !value.isWellFormed() || value.includes("\ufffd") : !Number.isSafeInteger(value)) throw new Error("no permanent id")
    return String(value)
  })
  return parts.length === 1 ? parts[0]! : parts.map(asPart).join(":")
}

const asPart = (text: string) => text.replaceAll("%", "%25").replaceAll(":", "%3A")

/** Whether this identity can still sign in: its provider is on, and the id is from the server or tenant that is set now. */
export function opens(name: string, id: string) {
  const client = clients.get(name)
  if (!client) return false
  const paths = [client.user_id].flat()
  const parts = id.split(":")
  return Object.entries(client.settings ?? {}).every(([setting, { claim, any = [] }]) => {
    const place = paths.findIndex((path) => path === `settings.${setting}` || path === claim)
    const value = client.values[setting]!
    return paths.length < 2 || place < 0 || any.includes(value) || parts[place] === asPart(value)
  })
}

/** One check of the data file. */
function holds(told: Told, check: Check): boolean {
  if ("any" in check) return check.any.some((one) => holds(told, one))
  const value = look(told, check.path)
  if (check.is) return check.is.some((wanted) => wanted === value)
  if (check.ends) return typeof value === "string" && value.toLowerCase().endsWith(check.ends)
  return typeof value === "string" && value !== ""
}

const asEmail = (value: unknown) => (typeof value === "string" ? readEmail(value) : null)

/**
 * The claims of an ID token. It comes straight from the provider over TLS, which OpenID Connect Core
 * 3.1.3.7 accepts in place of checking its signature. Never read one from anywhere else this way.
 */
function readIdToken(client: Client, token: unknown, nonce: string): Told {
  if (typeof token !== "string") throw new Error("no ID token")
  const claims = readJson(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"))
  const audience = Array.isArray(claims.aud) && claims.aud.length === 1 ? claims.aud[0] : claims.aud
  const time = now()
  if (![client.issuer!].flat().some((issuer) => fill(issuer, { claims }) === claims.iss)) throw new Error("wrong issuer")
  if (audience !== client.id) throw new Error("wrong audience")
  if (typeof claims.exp !== "number" || claims.exp <= time - 60) throw new Error("expired")
  if (typeof claims.iat !== "number" || claims.iat > time + 300) throw new Error("made in the future")
  if (client.nonce && claims.nonce !== nonce) throw new Error("wrong nonce")
  if (typeof claims.sub !== "string" || !claims.sub) throw new Error("no subject")
  for (const [part, { claim, any = [] }] of Object.entries(client.settings ?? {}))
    if (claim && !any.includes(client.values[part]!) && look({ claims }, claim) !== client.values[part]) throw new Error(`another ${part}`)
  return claims
}

/** Puts values where the data file says {claims.tid}. A missing one is trouble, not an empty text. */
const fill = (text: string, told: Told, write = (value: string) => value) =>
  text.replace(/\{([a-z_.]+)\}/g, (_, path) => {
    const value = look(told, path)
    if (typeof value !== "string" || !value) throw new Error(`no ${path}`)
    return write(value)
  })

/** An address made of a few answers, or nothing while one of them is missing. */
function address(text: string, told: Told) {
  try {
    return fill(text, told, encodeURIComponent)
  } catch {
    return null
  }
}

async function tradeCode(name: string, client: Client, code: string, verifier: string, query: Told, late: AbortSignal): Promise<Told> {
  const [idParam, secretParam] = client.client_params ?? ["client_id", "client_secret"]
  const secret = client.signed_secret ? signSecret(client) : client.secret
  const fields: Record<string, string> = {
    grant_type: "authorization_code",
    code,
    redirect_uri: callbackUrl(name),
    ...(client.pkce && { code_verifier: verifier }),
    ...(client.token_auth !== "basic" && { [idParam]: client.id, [secretParam]: secret }),
    // Such as a device id that must come along.
    ...Object.fromEntries((client.token_extras ?? []).map((extra) => [extra, query[extra] ?? ""])),
  }
  const headers: Record<string, string> = { ...client.token_headers }
  if (client.token_auth === "basic") headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.id)}:${encodeURIComponent(secret)}`).toString("base64")}`
  if (client.token_style === "json") headers["content-type"] = "application/json"
  const answer = client.token_style === "query"
    ? await fetchJson(`${atProvider(client.token)}?${new URLSearchParams(fields)}`, { headers }, late)
    : await fetchJson(atProvider(client.token), { method: "POST", headers, body: client.token_style === "json" ? JSON.stringify(fields) : new URLSearchParams(fields) }, late)
  // Every provider gives one, also when only the ID token is read. Some report a refusal with status 200.
  if (typeof answer?.access_token !== "string" || !answer.access_token) throw new Error("no access token")
  return answer
}

/** Apple wants a signed note instead of a fixed secret. */
function signSecret({ id, values, signed_secret }: Client) {
  const time = now()
  const part = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url")
  const head = part({ alg: "ES256", kid: values.key_id })
  const body = part({ iss: values.team_id, iat: time, exp: time + 300, aud: signed_secret, sub: id })
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(values.private_key!), dsaEncoding: "ieee-p1363" })
  return `${head}.${body}.${signature.toString("base64url")}`
}

async function ask(client: Client, request: Request, told: Told, late: AbortSignal) {
  const token: string = told.token.access_token
  const values = { ...told, access_token: token, client_id: client.id }
  const headers: Record<string, string> = { ...request.headers }
  for (const [header, value] of Object.entries(headers)) headers[header] = fill(value, values)
  if (request.bearer !== false) headers.authorization = `Bearer ${token}`
  if (request.json) headers["content-type"] = "application/json"
  const answer = await fetchJson(fill(atProvider(request.url), values, encodeURIComponent), {
    method: request.method ?? "GET",
    headers,
    body: request.json ? JSON.stringify(request.json) : request.form && new URLSearchParams(Object.entries(request.form).map(([key, value]) => [key, fill(value, values)])),
  }, late)
  if (!request.pick) return answer
  if (!Array.isArray(answer)) throw new Error("unexpected answer")
  return answer.find((one) => Object.entries(request.pick!).every(([key, value]) => one?.[key] === value))
}

async function fetchJson(url: string, init: RequestInit, late?: AbortSignal): Promise<any> {
  // Some refuse a request that doesn't say what sends it.
  const headers = { accept: "application/json", "user-agent": "authism", ...(init.headers as Record<string, string>) }
  const res = await fetch(url, { ...init, headers, redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(late ? [late] : [])]) })
  if (res.status !== 200 || !res.body) throw new Error(`answered ${res.status}`)
  const bytes = await readAtMost(res.body, 1024 * 1024)
  if (!bytes) throw new Error("answered too much")
  return readJson(new TextDecoder().decode(bytes))
}

/** The parser's own error repeats what it read, and that may be a token on its way to the log. */
function readJson(text: string) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error("did not answer in JSON")
  }
}

/** For the one you name by its issuer, the addresses come from its own discovery document. */
async function ready(name: string): Promise<Client> {
  const client = clients.get(name)!
  if (!client.discover) return client
  const known = found.get(name)
  if (!known) return discover(name, client)
  // Kept for a day. Then it is asked again on the side: nobody waits for it, and trouble there changes nothing.
  if (known.at <= now() - 86400) void discover(name, client).catch((error) => report(`the ${name} discovery document is an old one`, error))
  return known.client
}

const found = new Map<string, { client: Client; at: number }>()
const asking = new Map<string, Promise<Client>>()

/** Whoever comes while it is being asked waits for the same answer. A failure is not kept. */
function discover(name: string, client: Client) {
  const asked = asking.get(name) ?? readDiscovery(client).then((ready) => {
    found.set(name, { client: ready, at: now() })
    return ready
  }).finally(() => asking.delete(name))
  asking.set(name, asked)
  return asked
}

async function readDiscovery(client: Client): Promise<Client> {
  const issuer = client.issuer as string
  const told = await fetchJson(atProvider(`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`), {})
  if (told?.issuer !== issuer) throw new Error("the discovery document is another issuer's")
  const usable = (field: string) => {
    if (typeof told[field] !== "string" || !settings.isSafeAddress(told[field], true)) throw new Error(`no usable ${field}`)
    return told[field] as string
  }
  const methods = told.token_endpoint_auth_methods_supported
  return {
    ...client,
    authorize: usable("authorization_endpoint"),
    token: usable("token_endpoint"),
    token_auth: Array.isArray(methods) && methods.includes("client_secret_post") ? "body" : "basic",
    requests: told.userinfo_endpoint === undefined ? {} : { user: { url: usable("userinfo_endpoint") } },
  }
}
