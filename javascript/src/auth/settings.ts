// Reads the environment once. Anything half set or dangerous stops the server here, by name,
// and never with its value.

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
  const value = needed("AUTH_URL")
  const url = readUrl("AUTH_URL", value)
  if (url.origin !== value) refuse("AUTH_URL", "must be an origin only, like https://app.example.com: no path and no slash at the end")
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isThisMachine(url.hostname)))
    refuse("AUTH_URL", "must be https, except on your own machine")
  return value
}

/** Addresses of pretend providers, for tests: only on this machine, and never for an app on https. */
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

function google() {
  const client = pair("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET")
  const issuer = pretend("GOOGLE_ISSUER")
  return client && {
    id: client[0],
    secret: client[1],
    issuers: issuer ? [issuer] : ["https://accounts.google.com", "accounts.google.com"],
    authorizeUrl: issuer ? `${issuer}/authorize` : "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: issuer ? `${issuer}/token` : "https://oauth2.googleapis.com/token",
  }
}

function github() {
  const client = pair("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET")
  const site = pretend("GITHUB_URL") ?? "https://github.com"
  const api = pretend("GITHUB_API_URL") ?? "https://api.github.com"
  return client && {
    id: client[0],
    secret: client[1],
    authorizeUrl: `${site}/login/oauth/authorize`,
    tokenUrl: `${site}/login/oauth/access_token`,
    apiUrl: api,
  }
}

function smtp() {
  const server = pair("SMTP_HOST", "SMTP_FROM")
  const user = pair("SMTP_USER", "SMTP_PASSWORD")
  const tls = env("SMTP_TLS") ?? "starttls"
  if (tls !== "starttls" && tls !== "tls" && tls !== "none") refuse("SMTP_TLS", "must be starttls, tls or none")
  const port = Number(env("SMTP_PORT") ?? (tls === "tls" ? 465 : 587))
  if (!Number.isInteger(port) || port < 1 || port > 65535) refuse("SMTP_PORT", "must be a port number")
  if (!server) return null
  const [host, from] = server
  if (tls === "none" && !isThisMachine(host)) refuse("SMTP_TLS", "may only be none for a mail server on this machine")
  return { host, from, port, tls, user: user && { user: user[0], pass: user[1] } }
}

function tokenKey() {
  const both = pair("AUTH_TOKEN_KEY", "AUTH_TOKEN_AUDIENCE")
  if (!both) return null
  const seed = Buffer.from(both[0], "base64")
  if (seed.length !== 32 || seed.toString("base64") !== both[0]) refuse("AUTH_TOKEN_KEY", "must be 32 bytes in base64: openssl rand -base64 32")
  return { seed, audience: both[1] }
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

export const settings = {
  databaseUrl: databaseUrl(),
  url,
  https: url.startsWith("https:"),
  trustedProxies: proxies(),
  google: google(),
  github: github(),
  smtp: smtp(),
  token: tokenKey(),
}

/** Without mail settings, your own machine prints mail to the terminal. */
export const mailIsOn = Boolean(settings.smtp) || !settings.https
