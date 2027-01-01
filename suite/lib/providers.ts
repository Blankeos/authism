// Every provider of data/providers.json, played by one server. As strict as the real ones about the code,
// the secret, the callback address, PKCE and headers, and able to lie in all the ways an attacker would like.
// What they answer is in answers.json: the shapes from their own docs, with invented people.
import { generateKeyPairSync, sign, verify } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { AUTHISM, NotChecked } from "./config"

type Check = { any?: Check[]; path?: string; is?: unknown[]; ends?: string }
type Request = {
  url: string; method?: string; headers?: Record<string, string>; bearer?: false
  json?: unknown; form?: Record<string, string>; pick?: Record<string, unknown>
}
export type Provider = {
  name: string; settings?: Record<string, { default?: string; claim?: string; any?: string[] }>; authorize: string; params?: Record<string, string>; scope?: string; fragment?: string
  client_params?: [string, string]; pkce: boolean; form_post?: boolean; callback?: string[]
  token: string; token_auth?: string; token_style?: string; token_headers?: Record<string, string>; token_extras?: string[]; signed_secret?: string
  issuer?: string | string[]; nonce?: boolean; discover?: boolean; requests?: Record<string, Request>
  cancelled?: string[]; user_id: string | string[]; display_name?: string | string[]; email?: string; verified?: Check[]
}
type Json = Record<string, any>
type Answers = { settings?: Record<string, string>; callback?: Record<string, string>; token?: Json; claims?: Json; expect: { id: string; email: string | null; name: string | null; picture: string | null } } & Json

const here = (path: string) => JSON.parse(readFileSync(join(import.meta.dir, path), "utf8"))
export const ANSWERS: Record<string, Answers> = here("answers.json")
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" })
/** Other apps may use Google's older addresses, or ask it who someone is. */
const USUAL: Record<string, string> = {
  "https://accounts.google.com/o/oauth2/auth": "https://accounts.google.com/o/oauth2/v2/auth",
  "https://www.googleapis.com/oauth2/v4/token": "https://oauth2.googleapis.com/token",
  "https://accounts.google.com/o/oauth2/token": "https://oauth2.googleapis.com/token",
}
const ASK_GOOGLE = /^https:\/\/(openidconnect\.googleapis\.com\/v1|www\.googleapis\.com\/oauth2\/v\d)\/userinfo$/
const GOOGLE_KEYS = "https://www.googleapis.com/oauth2/v3/certs"
const signing = generateKeyPairSync("rsa", { modulusLength: 2048 })
const PRIVATE_KEY = keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string

/** Puts the settings of the answers into the addresses, as a server does with its own. */
const filled = (name: string, provider: Provider): Provider =>
  JSON.parse(JSON.stringify(provider), (_, value) =>
    typeof value === "string" ? value.replace(/\{([a-z_]+)\}/g, (whole, part) => ANSWERS[name]?.settings?.[part] ?? provider.settings?.[part]?.default ?? whole) : value)
/** For the one that is found by its issuer, what its discovery document says. */
const discovered = (provider: Provider, found?: Json): Provider => !found ? provider : {
  ...provider, authorize: found.authorization_endpoint, token: found.token_endpoint, requests: { user: { url: found.userinfo_endpoint } },
}
export const ALL: Record<string, Provider> = Object.fromEntries(
  Object.entries(here("../../data/providers.json") as Record<string, Provider>).map(([name, provider]) => [name, discovered(filled(name, provider), ANSWERS[name]?.discovery)]),
)
/** Ids with commas between them, or the app's own providers.json. */
const listed = process.env.AUTHISM_PROVIDERS
const chosen = listed === undefined ? Object.keys(ALL) : listed.endsWith(".json") ? Object.keys(JSON.parse(readFileSync(listed, "utf8"))) : listed.split(",")
/** The ones this app has. */
export const PROVIDERS = Object.fromEntries(Object.entries(ALL).filter(([name]) => chosen.includes(name)))
/** Their word about an email is enough to open an account. */
export const SURE = ["apple", "discord", "github", "gitlab", "google", "linkedin", "microsoft", "twitch"]
/** For tests that take any provider: the usual one, or another that the app has. */
const pick = (usual: string, but?: string) => [usual, "google", "github", ...SURE].find((name) => name in PROVIDERS && name !== but)
/** Google if it can be. */
export const ANY = pick("google") ?? "a provider"
/** GitHub if it can be, and a second one beside it. Both prove emails. */
export const ONE = pick("github") ?? "a provider"
export const TWO = pick("google", ONE) ?? "a second provider"
export const called = (name: string) => ALL[name]?.name ?? name
/** Ends a test that needs one the app doesn't have. */
export const need = (name: string) => {
  if (!(name in PROVIDERS)) throw new NotChecked(name in ALL ? `needs ${called(name)}, which this app doesn't have` : `needs ${name}`)
}
export const clientOf = (name: string) => ({ id: `${name}-client`, secret: `${name}-secret-0123456789` })

/** While `work` runs, this provider lives somewhere else, as a server with other settings sees it. */
export async function moved(name: string, from: string, to: string, work: () => Promise<void>) {
  const [provider, answers] = [PROVIDERS[name]!, ANSWERS[name]!]
  const move = <T>(what: T): T => JSON.parse(JSON.stringify(what).replaceAll(from, to))
  PROVIDERS[name] = move(provider)
  ANSWERS[name] = { ...answers, claims: move(answers.claims), discovery: move(answers.discovery ?? null) ?? undefined }
  await work().finally(() => Object.assign(PROVIDERS, { [name]: provider }) && Object.assign(ANSWERS, { [name]: answers }))
}

/** The variables that turn every provider on, and make this server play them. */
export function providerSettings(url: string, which = PROVIDERS): Record<string, string> {
  const all: Record<string, string> = { AUTH_TEST_PROVIDERS: url }
  for (const [name, provider] of Object.entries(which)) {
    const set = (part: string, value: string) => (all[`${name}_${part}`.toUpperCase()] = value)
    set("client_id", clientOf(name).id)
    if (!provider.signed_secret) set("client_secret", clientOf(name).secret)
    for (const [part, value] of Object.entries(ANSWERS[name]?.settings ?? {})) set(part, part === "private_key" ? PRIVATE_KEY.trim() : value)
  }
  return all
}

/** Who agrees at the provider. Left out: the one in its docs. */
export type Person = {
  /** The permanent id. */
  id?: string
  email?: string | null
  /** Whether the provider says it verified the email. Default true. */
  verified?: boolean
  name?: string
  /** Any other field, by its path: `{ "claims.iss": "https://evil.example" }`. Undefined takes it out. */
  set?: Record<string, unknown>
}
type Grant = { provider: string; person: Person; query: Record<string, string> }

const b64 = (data: ArrayBuffer | string) => Buffer.from(data as string).toString("base64url")

/** Where a path of the data file leads: the thing that holds it, and its key there, which may have dots. */
function find(answers: Json, path: string): [Json, string] {
  const dot = path.indexOf(".")
  if (Object.hasOwn(answers, path) || dot < 0) return [answers, path]
  const key = path.slice(0, dot)
  if (answers[key] === null || typeof answers[key] !== "object") answers[key] = {}
  return find(answers[key], path.slice(dot + 1))
}

function put(answers: Json, path: string, value: unknown) {
  const [holder, key] = find(answers, path)
  if (value === undefined) delete holder[key]
  else holder[key] = value
}

const read = (answers: Json, path: string): unknown => {
  const [holder, key] = find(answers, path)
  return holder[key]
}

export class Providers {
  url = ""
  /** How often a discovery document was asked for, and whether the issuer leaves everyone waiting. */
  discoveries = 0
  silent = false
  /** What the token endpoints do: the usual, or trouble. */
  trouble: "none" | "broken" | "huge" | "redirect" | "bare" | "shapeless" = "none"
  /** What it says the access token is. */
  access = (token: string): unknown => token
  /** Whether someone followed a redirect, which would carry the secret along. */
  followed = false
  /** Everything handed out that a server must never print. */
  secrets = new Set<string>(Object.keys(PROVIDERS).map((name) => clientOf(name).secret))
  /** Why the last request was refused, for whoever has to find out. */
  refused = ""
  /** The callback an app registered, for one that doesn't name it on the way. */
  registered = (_: string) => ""
  /** A call to a mail service, in an app that isn't Authism. */
  mail = async (_body: string, _form: boolean) => {}
  /** What a browser sees at the provider. The suite needs none: it calls `approve`. */
  page = (_: Request_): Response | Promise<Response> => new Response("?", { status: 404 })
  private codes = new Map<string, Grant>()
  private tokens = new Map<string, Grant>()
  private server?: ReturnType<typeof Bun.serve>

  async start(port = 0) {
    this.server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 60, fetch: (req) => this.answer(req) })
    this.url = `http://127.0.0.1:${this.server.port}`
    return this
  }

  stop() {
    this.server?.stop(true)
  }

  /** Nobody answers at all while `work` runs. */
  async gone(work: () => Promise<void>) {
    const port = this.server!.port
    await this.server!.stop(true)
    await work().finally(() => this.start(port))
  }

  /** The address at this server that plays this one. */
  at(address: string) {
    return address.replace(/^https:\//, this.url)
  }

  /** The address of ours for one an app used, also when that is an older one. */
  private usual(url: string) {
    if (AUTHISM) return url
    const [address = "", query] = url.replace(`${this.url}/`, "https://").split("?")
    return this.at(USUAL[address] ?? address) + (query === undefined ? "" : `?${query}`)
  }

  /** Which provider an address of ours belongs to. */
  whose(address: string) {
    const bare = (one: string) => one.split(/[?#]/)[0]!
    return Object.entries(PROVIDERS).find(([, one]) => bare(this.at(one.authorize)) === bare(address))?.[0]
  }

  /** What happens at the provider when `person` agrees: the address their browser goes back to. */
  approve(url: string, person: Person = {}): string {
    const authorizeUrl = this.usual(url)
    const provider = this.whose(authorizeUrl)
    if (!provider) throw new Error(`No provider at ${authorizeUrl}`)
    const query = Object.fromEntries(new URL(authorizeUrl).searchParams)
    const code = crypto.randomUUID()
    this.secrets.add(code)
    this.codes.set(code, { provider, person, query })
    const back = new URL(query.redirect_uri || this.registered(provider))
    for (const [name, value] of Object.entries({ ...ANSWERS[provider]?.callback, ...(PROVIDERS[provider]!.callback?.includes("name") && person.name && { name: person.name }), code, state: query.state ?? "" })) back.searchParams.set(name, value)
    return back.toString()
  }

  private async answer(req: Request_): Promise<Response> {
    const { pathname, searchParams, origin } = new URL(req.url)
    if (!AUTHISM && /^\/mail(\/|$)/.test(pathname)) return this.mail(await req.text(), !req.headers.get("content-type")?.includes("json")).then(() => Response.json({ id: "pretend", message: "OK" }))
    const address = this.usual(origin + pathname)
    if (!AUTHISM) {
      const real = address.replace(`${this.url}/`, "https://")
      if (real === GOOGLE_KEYS) return Response.json({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "pretend", alg: "RS256", use: "sig" }] })
      const grant = this.tokens.get(/^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? searchParams.get("access_token") ?? "")
      if (ASK_GOOGLE.test(real) && grant?.provider === "google") {
        const { claims } = this.answersOf("google", grant)
        return Response.json({ ...claims, id: claims.sub, verified_email: claims.email_verified })
      }
    }
    if (pathname === "/elsewhere") this.followed = true
    if (this.whose(address)) return this.page(req)
    for (const [name, provider] of Object.entries(PROVIDERS)) {
      if (address === this.at(provider.token.split("?")[0]!)) {
        if (this.trouble === "broken") return new Response("<h1>Oops</h1>", { status: 502 })
        if (this.trouble === "redirect") return Response.redirect(`${this.url}/elsewhere`, 307)
        if (this.trouble === "bare") {
          const token = `gho_${crypto.randomUUID().replaceAll("-", "")}`
          this.secrets.add(token)
          return new Response(token)
        }
        if (this.trouble === "huge") return new Response(`{"x":"${"a".repeat(3 << 20)}"}`)
        try {
          return Response.json(await this.trade(req, name, provider))
        } catch (error) {
          this.refused = `${name}: ${(error as Error).message}`
          // GitHub and a few others report a refusal with status 200.
          return Response.json({ error: "invalid_grant" }, { status: name === "github" ? 200 : 400 })
        }
      }
      if (provider.discover && address === this.at(`${provider.issuer}/.well-known/openid-configuration`)) {
        this.discoveries++
        if (this.silent) return new Promise(() => {})
        return Response.json(ANSWERS[name]!.discovery)
      }
      for (const [part, request] of Object.entries(provider.requests ?? {})) {
        if (address !== this.at(request.url.split("?")[0]!)) continue
        try {
          return Response.json(await this.tell(req, searchParams, name, part, request))
        } catch (error) {
          this.refused = `${name} ${part}: ${(error as Error).message}`
          return Response.json({ message: "Bad credentials" }, { status: 401 })
        }
      }
    }
    return new Response("?", { status: 404 })
  }

  /** The token endpoint. Whatever is missing or wrong here is a real provider's refusal. */
  private async trade(req: Request_, name: string, provider: Provider) {
    const need = (true_: unknown, what: string) => {
      if (!true_) throw new Error(what)
    }
    if (!AUTHISM) {
      // Real ones are easier on their callers than we are on our own code.
      const text = await req.text()
      const form = req.headers.get("content-type")?.includes("json") ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text))
      const grant = this.codes.get(form.code)
      this.codes.delete(form.code)
      need(grant?.provider === name, "code")
      const challenge = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.code_verifier ?? "")))
      need(!grant!.query.code_challenge || [challenge, form.code_verifier].includes(grant!.query.code_challenge), "PKCE")
      return this.token(name, provider, grant!)
    }
    need(req.method === (provider.token_style === "query" ? "GET" : "POST"), "method")
    need(req.headers.get("content-type")?.startsWith(provider.token_style === "json" ? "application/json" : "application/x-www-form-urlencoded") ?? provider.token_style === "query", "content type")
    const text = provider.token_style === "query" ? new URL(req.url).search : await req.text()
    const form: Record<string, string> = provider.token_style === "json" ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text))
    for (const [header, value] of Object.entries(provider.token_headers ?? {})) need(req.headers.get(header) === value, header)

    const [idParam, secretParam] = provider.client_params ?? ["client_id", "client_secret"]
    const basic = /^Basic (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]
    // Where the docs give one way, the other one is not accepted.
    need(Boolean(basic) === (provider.token_auth === "basic"), "client authentication")
    const [id, secret] = basic ? Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent) : [form[idParam], form[secretParam]]
    need(id === clientOf(name).id, "client id")
    need(provider.signed_secret ? isSigned(secret ?? "", name, provider.signed_secret) : secret === clientOf(name).secret, "client secret")

    const grant = this.codes.get(form.code ?? "")
    this.codes.delete(form.code ?? "")
    need(grant && grant.provider === name, "code")
    const { query } = grant!
    need(form.grant_type === "authorization_code", "grant type")
    need(query[idParam] === id && query.redirect_uri === form.redirect_uri, "callback address")
    const challenge = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.code_verifier ?? "")))
    need(provider.pkce ? query.code_challenge === challenge && query.code_challenge_method === "S256" : !form.code_verifier, "PKCE")
    for (const extra of provider.token_extras ?? []) need(form[extra] === (extra === "state" ? query.state : ANSWERS[name]?.callback?.[extra]), extra)

    return this.token(name, provider, grant!)
  }

  private token(name: string, provider: Provider, grant: Grant) {
    const token = crypto.randomUUID()
    this.secrets.add(token)
    this.tokens.set(token, grant)
    const answers = this.answersOf(name, grant)
    return { token_type: "bearer", ...answers.token, access_token: this.access(token), ...(provider.issuer && { id_token: idToken(answers.claims) }) }
  }

  /** An answer to a request with the access token. */
  private async tell(req: Request_, query: URLSearchParams, name: string, part: string, request: Request) {
    const form = request.form ? Object.fromEntries(new URLSearchParams(await req.text())) : {}
    const token = request.bearer === false ? form.access_token ?? query.get("access_token") : /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1]
    const grant = this.tokens.get(token ?? "")
    if (grant?.provider !== name) throw new Error("access token")
    if (req.method !== (request.method ?? "GET")) throw new Error("method")
    const answers = this.answersOf(name, grant)
    const given: Json = { ...answers, access_token: token, client_id: clientOf(name).id }
    const fill = (text: string) => text.replace(/\{([a-z_.]+)\}/g, (_, path: string) => String(read(given, path)))
    if (!AUTHISM) return answers[part]
    if (!req.headers.get("user-agent")) throw new Error("user-agent")
    for (const [header, value] of Object.entries(request.headers ?? {})) if (req.headers.get(header) !== fill(value)) throw new Error(header)
    for (const [key, value] of new URL(request.url).searchParams) if (query.get(key) !== fill(value)) throw new Error(key)
    for (const [key, value] of Object.entries(request.form ?? {})) if (form[key] !== fill(value)) throw new Error(key)
    if (request.json && JSON.stringify(await req.json()) !== JSON.stringify(request.json)) throw new Error("body")
    // As GitHub's emails when the token may not read them, but with status 200.
    if (request.pick && this.trouble === "shapeless") return { message: "Something else" }
    return answers[part]
  }

  /** What the docs show, with this person in it. */
  private answersOf(name: string, { person, query }: Grant): Json {
    const provider = PROVIDERS[name]!
    const answers: Json = structuredClone(ANSWERS[name] ?? {})
    // Where a list comes back, the entry that counts is changed.
    const lists: [string, unknown[]][] = []
    for (const [part, { pick }] of Object.entries(provider.requests ?? {}))
      if (pick) {
        lists.push([part, answers[part]])
        answers[part] = answers[part].find((one: Json) => Object.entries(pick).every(([key, value]) => one[key] === value))
      }
    const time = Math.floor(Date.now() / 1000)
    if (provider.issuer) Object.assign((answers.claims ??= {}), { aud: clientOf(name).id, iat: time, exp: time + 3600, ...(query.nonce && { nonce: query.nonce }) })
    if (person.id !== undefined) {
      const path = [provider.user_id].flat().at(-1)!
      const was = read(answers, path)
      put(answers, path, typeof was === "number" ? Number(person.id) : person.id)
      // Both answers are about one person.
      if (provider.issuer && answers.user?.sub !== undefined) answers.claims.sub = answers.user.sub = person.id
    }
    if (person.email !== undefined && provider.email) put(answers, provider.email, person.email ?? undefined)
    if (person.verified !== undefined)
      for (const check of provider.verified ?? []) if (check.path && check.is) put(answers, check.path, person.verified ? check.is[0] : false)
    if (person.name !== undefined) put(answers, [provider.display_name].flat()[0]!, person.name)
    // What people let everyone see, which is mostly nothing. The list has the address.
    if (!AUTHISM && name === "github") answers.user.email = null
    for (const [path, value] of Object.entries(person.set ?? {})) put(answers, path, value)
    for (const [part, list] of lists) if (!Array.isArray(answers[part])) answers[part] = [...list.slice(1), answers[part]]
    return answers
  }
}

type Request_ = globalThis.Request

/** The signature is junk: the spec takes the token straight from the provider instead of checking it. Other apps may check. */
const idToken = (claims: unknown) => {
  const signed = [{ alg: "RS256", typ: "JWT", kid: "pretend" }, claims].map((part) => b64(JSON.stringify(part))).join(".")
  return `${signed}.${AUTHISM ? "c2lnbmF0dXJl" : b64(sign("sha256", Buffer.from(signed), signing.privateKey) as unknown as ArrayBuffer)}`
}

/** Apple's kind of client secret: a short note signed with the developer's key. */
function isSigned(note: string, name: string, audience: string) {
  const [head = "", body = "", signature = ""] = note.split(".")
  const open = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString())
  const [{ alg, kid }, claims] = [open(head), open(body)]
  const { team_id, key_id } = ANSWERS[name]!.settings!
  const time = Date.now() / 1000
  return (
    alg === "ES256" && kid === key_id && claims.iss === team_id && claims.sub === clientOf(name).id && claims.aud === audience &&
    claims.iat <= time + 5 && claims.exp > time && claims.exp < time + 180 * 86400 &&
    verify("sha256", Buffer.from(`${head}.${body}`), { key: keys.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"))
  )
}
