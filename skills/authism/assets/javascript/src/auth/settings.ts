// Reads the environment once. Anything half set or dangerous stops the server here, by name,
// and never with its value.
import { createPrivateKey } from "node:crypto"
import { readFileSync } from "node:fs"

const env = (name: string) => process.env[name]?.trim() || undefined

function refuse(name: string, why: string): never {
  throw new Error(`${name} ${why}`)
}

function needed(name: string) {
  return env(name) ?? refuse(name, "is not set")
}

/** Both or neither. */
function pair(first: string, second: string): [string, string] | null {
  const [a, b] = [env(first), env(second)]
  if (a && b) return [a, b]
  if (a) refuse(second, `is not set, but ${first} is`)
  if (b) refuse(first, `is not set, but ${second} is`)
  return null
}

const isThisMachine = (hostname: string) => ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname)

function readUrl(name: string, value: string) {
  try {
    return new URL(value)
  } catch {
    return refuse(name, "can't be read as an address")
  }
}

function authUrl() {
  // Enough for a first try. Once links and callbacks leave this machine, guessing would send people astray.
  const away = ["SMTP_HOST", ...Object.keys(providers).map((name) => `${name.toUpperCase()}_CLIENT_ID`)].some(env)
  const value = env("AUTH_URL") ?? (away ? needed("AUTH_URL") : `http://localhost:${env("PORT") ?? 3000}`)
  const url = readUrl("AUTH_URL", value)
  if (url.origin !== value) refuse("AUTH_URL", "must be an origin only, like https://app.example.com: no path and no slash at the end")
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isThisMachine(url.hostname)))
    refuse("AUTH_URL", "must be https, except on your own machine")
  return value
}

/** Where all providers are played by one server, for tests: only on this machine, and never for an app on https. */
function pretend(name: string) {
  const value = env(name)
  if (value && !isThisMachine(readUrl(name, value).hostname)) refuse(name, "is for tests and may only point at this machine")
  if (value && url.startsWith("https:")) refuse(name, "is for tests and can't be used when AUTH_URL is https")
  return value
}

function proxies() {
  const value = env("AUTH_TRUSTED_PROXIES") ?? "0"
  if (!/^\d{1,2}$/.test(value)) refuse("AUTH_TRUSTED_PROXIES", "must be a whole number, 0 or more")
  return Number(value)
}

/** One entry of data/providers.json: what references/provider-data.md describes. */
export type Provider = {
  name: string
  /** What the developer fills in besides the client: each is {name} in the addresses. */
  settings?: Record<string, { default?: string; claim?: string; any?: string[] }>
  authorize: string
  params?: Record<string, string>
  scope?: string
  fragment?: string
  client_params?: [id: string, secret: string]
  pkce: boolean
  form_post?: boolean
  callback?: string[]
  cancelled?: string[]
  token: string
  token_auth?: "body" | "basic"
  token_style?: "form" | "json" | "query"
  token_headers?: Record<string, string>
  token_extras?: string[]
  signed_secret?: string
  issuer?: string | string[]
  nonce?: boolean
  discover?: boolean
  requests?: Record<string, Request>
  user_id: string | string[]
  display_name?: string | string[]
  picture?: string
  email?: string
  verified?: Check[]
}
export type Check = { any: Check[] } | { path: string; is?: unknown[]; ends?: string }
export type Request = {
  url: string; method?: "GET" | "POST"; headers?: Record<string, string>; bearer?: false
  json?: unknown; form?: Record<string, string>; pick?: Record<string, unknown>
}
export type Client = Provider & { id: string; secret: string; values: Record<string, string> }

const providers: Record<string, Provider> = JSON.parse(readFileSync(new URL("./providers.json", import.meta.url), "utf8"))
/** Every provider there is, on or off. */
export const isKnown = (name: string) => Object.hasOwn(providers, name)

/** The ones that are set up. */
export const clients = new Map<string, Client>()
function readClients() {
  for (const [name, provider] of Object.entries(providers)) {
    const variable = (part: string) => `${name}_${part}`.toUpperCase()
    const parts = Object.entries(provider.settings ?? {})
    const secret = provider.signed_secret ? [] : ["client_secret"]
    const necessary = ["client_id", ...secret, ...parts.filter(([, part]) => part.default === undefined).map(([part]) => part)].map(variable)
    const given = [...necessary, ...parts.map(([part]) => variable(part))].find(env)
    if (!given) continue
    for (const one of necessary) if (!env(one)) refuse(one, `is not set, but ${given} is`)
    const values = Object.fromEntries(parts.map(([part, { default: usual }]) => [part, readPart(variable(part), env(variable(part)) ?? usual!)]))
    const filled = JSON.parse(JSON.stringify(provider), (_, value) =>
      typeof value === "string" ? value.replace(/\{([a-z_]+)\}/g, (whole, part) => values[part] ?? whole) : value)
    // It is compared with what the ID token says, so a name for the same thing would shut everyone out.
    for (const [part, { claim, any = [] }] of parts)
      if (claim && !any.includes(values[part]!) && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(values[part]!))
        refuse(variable(part), `must be ${any.join(", ")}, or the id: 32 lower-case letters and digits with dashes`)
    clients.set(name, { ...filled, values, id: needed(variable("client_id")), secret: env(variable("client_secret")) ?? "" })
  }
}

/** It ends up inside an address, so it may only be one piece of it, unless it is an address itself. */
function readPart(name: string, value: string) {
  if (name.endsWith("_ISSUER")) return isSafeAddress(value) ? value : refuse(name, "must be an https address")
  // People see it on a button and in mails.
  if (name.endsWith("_NAME")) return [...value].length <= 100 && !/\p{Cc}/u.test(value) ? value : refuse(name, "must be a name of 1 to 100 characters, on one line")
  if (name.endsWith("_PRIVATE_KEY")) {
    const key = value.replaceAll("\\n", "\n")
    try {
      if (createPrivateKey(key).asymmetricKeyDetails?.namedCurve === "prime256v1") return key
    } catch {}
    return refuse(name, "must be the .p8 key: PEM text, with line breaks or \\n")
  }
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) ? value : refuse(name, "must be only the name itself: no https:// and no /")
}

/** https, or on this machine while the app itself is. */
function isSafeAddress(value: string, query = false) {
  if (!URL.canParse(value)) return false
  const { protocol, hostname, username, search, hash } = new URL(value)
  return !username && (query || !search) && !hash && (protocol === "https:" || (protocol === "http:" && isThisMachine(hostname) && !url.startsWith("https:")))
}

function smtp() {
  const server = pair("SMTP_HOST", "SMTP_FROM")
  const user = pair("SMTP_USER", "SMTP_PASSWORD")
  const tls = env("SMTP_TLS") ?? "starttls"
  if (tls !== "starttls" && tls !== "tls" && tls !== "none") refuse("SMTP_TLS", "must be starttls, tls or none")
  const port = Number(env("SMTP_PORT") ?? (tls === "tls" ? 465 : 587))
  if (!Number.isInteger(port) || port < 1 || port > 65535) refuse("SMTP_PORT", "must be a port number")
  if (!server) {
    const lonely = ["SMTP_PORT", "SMTP_TLS", "SMTP_USER"].find(env)
    return lonely ? refuse("SMTP_HOST", `is not set, but ${lonely} is`) : null
  }
  const [host, from] = server
  if (tls === "none" && !isThisMachine(host)) refuse("SMTP_TLS", "may only be none for a mail server on this machine")
  // The brackets around an IPv6 address belong to web addresses. A certificate has none.
  return { host: host.replace(/^\[(.*)\]$/, "$1"), from, port, tls, user: user && { user: user[0], pass: user[1] } }
}

/** Whether an email must be proven before it counts. Never decided by what else is missing. */
function confirmEmail() {
  const value = env("AUTH_CONFIRM_EMAIL") ?? "on"
  if (value !== "on" && value !== "off" && value !== "terminal") refuse("AUTH_CONFIRM_EMAIL", "must be on, off or terminal")
  if (value === "on" && !env("SMTP_HOST") && !env("SMTP_FROM"))
    refuse("SMTP_HOST", "is not set, and emails can't be confirmed without it. Set it, or choose AUTH_CONFIRM_EMAIL=off to let people in unconfirmed (AUTH_CONFIRM_EMAIL=terminal prints the mails, on your own machine)")
  if (value === "terminal" && env("SMTP_HOST")) refuse("AUTH_CONFIRM_EMAIL", "is terminal, but SMTP_HOST is set: choose one")
  if (value === "terminal" && url.startsWith("https:")) refuse("AUTH_CONFIRM_EMAIL", "may only be terminal on your own machine")
  return value
}

/** Whether a provider that proves an email may open the account that has it. */
function linkByEmail() {
  const value = env("AUTH_LINK_BY_EMAIL") ?? "on"
  if (value !== "on" && value !== "off") refuse("AUTH_LINK_BY_EMAIL", "must be on or off")
  return value === "on"
}

function readKey(name: string, value: string) {
  const key = Buffer.from(value, "base64")
  return key.length === 32 && key.toString("base64") === value ? key : refuse(name, "must be 32 bytes in base64: openssl rand -base64 32")
}

function tokenKey() {
  const both = pair("AUTH_TOKEN_KEY", "AUTH_TOKEN_AUDIENCE")
  return both && { seed: readKey("AUTH_TOKEN_KEY", both[0]), audience: both[1] }
}

/** Turns signing in with a mailed code on. */
function codeKey() {
  const value = env("AUTH_CODE_KEY")
  if (!value) return null
  if (!env("SMTP_HOST") && env("AUTH_CONFIRM_EMAIL") !== "terminal") refuse("SMTP_HOST", "is not set, but AUTH_CODE_KEY is: codes go out by mail")
  return readKey("AUTH_CODE_KEY", value)
}

/** The tables of level 2 must be there then. */
function organizations() {
  const value = env("AUTH_ORGANIZATIONS") ?? "off"
  if (value !== "on" && value !== "off") refuse("AUTH_ORGANIZATIONS", "must be on or off")
  return value === "on"
}

/**
 * Where a phone app may be sent back to. Compared letter by letter, so nothing here is a pattern. Never this
 * site itself: a script in one of its pages could read the code there. A scheme with a dot is nobody else's.
 */
/** The host and port. A dot at the end of a host names the same one. */
const samePlace = (address: string) => new URL(address).origin.replace(/\.(?=:\d+$|$)/, "")

function appUrls() {
  const all = (env("AUTH_APP_URLS") ?? "").split(",").map((one) => one.trim()).filter(Boolean)
  for (const one of all) {
    const whole = /^(https:\/\/[a-z0-9.-]+(:\d+)?\/|[a-z][a-z0-9+-]*\.[a-z0-9+.-]*:\/)[!-~]*$/.test(one) && !/[?#*@\\]/.test(one) && URL.canParse(one)
    if (!whole) refuse("AUTH_APP_URLS", "must be whole addresses with commas between them, like https://phone.example.com/signed-in or com.example.app:/signed-in, without ? # * @")
    if (samePlace(one) === samePlace(url)) refuse("AUTH_APP_URLS", "must not be on the address of AUTH_URL: a script there could read what comes back. Give the app a host of its own")
  }
  return all
}

/** A half-read address would otherwise turn up in a driver's error, password and all. */
function databaseUrl() {
  const value = needed("DATABASE_URL")
  if (value.startsWith("file:")) return value
  const url = readUrl("DATABASE_URL", value)
  if (!/^postgres(ql)?:$/.test(url.protocol)) refuse("DATABASE_URL", "must start with postgres:// or file:")
  if (!url.hostname || (url.pathname + url.search + url.hash).includes("@"))
    refuse("DATABASE_URL", "can't be read. Write / ? # and @ in the password as %2F %3F %23 and %40")
  return value
}

const url = authUrl()
readClients()

const pretended = pretend("AUTH_TEST_PROVIDERS")
/** The address itself, or the same one at the pretend server: https://a.example/b is its /a.example/b. */
export const atProvider = (address: string) => (pretended ? address.replace(/^https:\/\//, `${pretended}/`) : address)

export const settings = {
  databaseUrl: databaseUrl(),
  url,
  https: url.startsWith("https:"),
  trustedProxies: proxies(),
  isSafeAddress,
  linkByEmail: linkByEmail(),
  confirmEmail: confirmEmail(), // Before the mail server: it names the way to do without one.
  smtp: smtp(),
  token: tokenKey(),
  codeKey: codeKey(),
  organizations: organizations(),
  appUrls: appUrls(),
}

export const mailIsOn = settings.smtp !== null || settings.confirmEmail === "terminal"
export const mustConfirm = settings.confirmEmail !== "off"
