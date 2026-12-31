// Starts the server under test with an empty database, pretend mail and pretend providers.
import { SQL } from "bun"
import { afterAll } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MailServer, codeIn, linkIn } from "./mail"
import { type Person, Providers, providerSettings } from "./providers"

export { linkIn } from "./mail"
export type { Person } from "./providers"

const COMMAND = process.env.AUTHISM_CMD
const FOLDER = process.env.AUTHISM_DIR ?? process.cwd()
/** `sqlite`, or the address of a PostgreSQL server where databases may be made. */
const DATABASE = process.env.AUTHISM_DATABASE ?? "sqlite"
const HAS_ENV_FILE = existsSync(join(FOLDER, ".env"))
/** Every name in references/settings.md but PORT. */
const SETTINGS = [
  "DATABASE_URL", "AUTH_URL", "AUTH_CONFIRM_EMAIL", "AUTH_LINK_BY_EMAIL", ...Object.keys(providerSettings("")),
  "SMTP_HOST", "SMTP_FROM", "SMTP_PORT", "SMTP_TLS", "SMTP_USER", "SMTP_PASSWORD", "AUTH_TRUSTED_PROXIES",
  "AUTH_TOKEN_KEY", "AUTH_TOKEN_AUDIENCE", "AUTH_CODE_KEY", "AUTH_APP_URLS", "AUTH_ORGANIZATIONS", "HOST",
]
/** Every provider off. */
export const NO_PROVIDERS = Object.fromEntries(Object.keys(providerSettings("")).map((name) => [name, undefined]))
/** A server that is running already, instead of a command. */
const RUNNING = process.env.AUTHISM_URL

export const PASSWORD = "a quiet river at dawn"
export const OTHER_PASSWORD = "seven green umbrellas"
export const DAY = 86400
export const now = () => Math.floor(Date.now() / 1000)

let count = Date.now() % 1e9
/** A new address each time, so tests never meet. */
export const newEmail = (name = "ana") => `${name}.${(count++).toString(36)}@example.com`
export const newId = () => String(count++)
const newAddress = () => `10.${crypto.getRandomValues(new Uint8Array(3)).join(".")}`

/** Where the pretend phone app waits: a link that only it can open, and an address of its own making. */
export const APP_LINK = "https://phone.example.com/signed-in"
export const APP_SCHEME = "com.example.phone:/signed-in"

type Env = Record<string, string | undefined>
export type Answer = { status: number; headers: Headers; body: any; text: string; cookies: SetCookie[] }
export type SetCookie = { name: string; value: string; attributes: Record<string, string> }

/** The settings every server gets; a test may change some. */
function settings(port: number, database: string, mail: MailServer, providers: Providers): Env {
  return {
    DATABASE_URL: database,
    PORT: String(port),
    AUTH_URL: `http://localhost:${port}`,
    AUTH_TRUSTED_PROXIES: "1",
    ...providerSettings(providers.url),
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(mail.port),
    SMTP_TLS: "none",
    SMTP_FROM: "Pretend App <app@example.com>",
    AUTH_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
    AUTH_TOKEN_AUDIENCE: "pretend-service",
    AUTH_CODE_KEY: Buffer.alloc(32, 9).toString("base64"),
    AUTH_APP_URLS: `${APP_LINK}, ${APP_SCHEME}`,
  }
}

export class App {
  /** Where requests go. */
  base = ""
  /** What the server believes its address is. */
  origin = ""
  output = ""
  private secrets = new Set<string>()
  private env: Env = {}
  private process?: Bun.Subprocess<"ignore", "pipe", "pipe">
  private logs: ReadableStreamDefaultReader<Uint8Array>[] = []

  constructor(
    public db: SQL,
    public mail: MailServer,
    public providers: Providers,
    private dropDatabase = async () => {},
  ) {}

  run(env: Env) {
    this.env = env
    this.origin = env.AUTH_URL ?? `http://localhost:${env.PORT}`
    this.base = `http://127.0.0.1:${env.PORT}`
    const full: Env = { ...keep(process.env, ["PATH", "HOME", "TMPDIR", "SystemRoot"]), ...env }
    // Empty counts as not set, and keeps the app's own .env from filling it in.
    if (HAS_ENV_FILE) for (const name of SETTINGS) full[name] ??= ""
    this.process = Bun.spawn(["sh", "-c", `exec ${COMMAND}`], {
      cwd: FOLDER, env: full, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    })
    this.logs = [this.process.stdout, this.process.stderr].map((stream) => stream.getReader())
    for (const log of this.logs) void this.collect(log)
    return this.process
  }

  private async collect(log: ReadableStreamDefaultReader<Uint8Array>) {
    const decoder = new TextDecoder()
    for (let part = await log.read(); !part.done; part = await log.read()) this.output += decoder.decode(part.value, { stream: true })
  }

  /** Nobody reads what it prints any more, as when the program that kept its log ended. */
  async deafen() {
    await Promise.all(this.logs.map((log) => log.cancel()))
  }

  async ready() {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      if (this.process && this.process.exitCode !== null) throw new Error(`The server stopped:\n${this.output}`)
      if (await fetch(`${this.base}/auth/methods`).then((r) => r.ok, () => false)) return this
      await Bun.sleep(25)
    }
    throw new Error(`The server did not answer at ${this.base}\n${this.output}`)
  }

  /** Whatever must never turn up in the server's output. */
  secret(value: string) {
    if (value.length >= 20) this.secrets.add(value)
  }

  leaked() {
    return [...this.secrets, ...this.providers.secrets].filter((s) => this.output.includes(s))
  }

  /** Every change of this kind to this table fails while `work` runs, as when the database is in trouble. */
  async failing(change: "INSERT" | "UPDATE" | "DELETE", table: string, work: () => Promise<void>) {
    const sqlite = this.db.options.adapter === "sqlite"
    if (!sqlite) await this.db.unsafe("CREATE OR REPLACE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'pretend trouble'; END $$")
    await this.db.unsafe(`CREATE TRIGGER trouble BEFORE ${change} ON ${table} ${sqlite ? "BEGIN SELECT RAISE(ABORT, 'pretend trouble'); END" : "FOR EACH ROW EXECUTE FUNCTION refuse()"}`)
    await work().finally(() => this.db.unsafe(`DROP TRIGGER trouble${sqlite ? "" : ` ON ${table}`}`))
  }

  /** Asks it to stop, as a new version taking its place does, and waits until it has. */
  async leave() {
    this.process?.kill("SIGTERM")
    return this.process?.exited
  }

  /** The same database, started again with other settings. */
  async restart(changes: Env) {
    this.process?.kill("SIGKILL")
    await this.process?.exited
    this.run({ ...this.env, ...changes })
    return this.ready()
  }

  async stop() {
    this.process?.kill("SIGKILL")
    await this.process?.exited
    await this.db.close()
    await this.dropDatabase()
    this.mail.stop()
    this.providers.stop()
  }

  browser(address = newAddress()) {
    return new Browser(this, address)
  }

  /** The app on someone's phone. `browser` is the phone's own, with its own cookies. */
  phone(address = newAddress()) {
    return new Phone(this, address)
  }

  /** Asks while a change to the same rows is under way: whoever asks sees the rows as they were, then waits. */
  async during<T>(change: (tx: SQL) => Promise<unknown>, ask: () => Promise<T>) {
    let asked: Promise<T>
    await this.db.begin(async (tx) => {
      await change(tx)
      asked = ask()
      asked.catch(() => {})
      await Bun.sleep(200)
    })
    return asked!
  }

  /** Every value in every table, to look for things that should not be there. */
  async everything() {
    const tables = ["auth_user", "auth_account", "auth_session", "auth_token", "auth_flow", "auth_limit"]
    const rows = await Promise.all(tables.map((t) => this.db.unsafe(`SELECT * FROM ${t}`)))
    return JSON.stringify(rows)
  }

  /** An account with a password, and a browser signed in to it. */
  async member(options: { email?: string; password?: string; name?: string } = {}) {
    const email = options.email ?? newEmail()
    const password = options.password ?? PASSWORD
    const browser = this.browser()
    const { token } = await this.link(browser, "/auth/sign-up", email)
    const done = await browser.post("/auth/sign-up/finish", { token, password, name: options.name })
    if (done.status !== 200) throw new Error(`Could not sign up: ${done.status} ${done.text}`)
    return { email, password, browser, id: done.body.user.id as string }
  }

  /** Asks for a link and takes it out of the mail. */
  async link(browser: Browser, path: string, email: string) {
    const since = this.mail.mails.length
    const asked = await browser.post(path, { email })
    if (asked.status !== 200) throw new Error(`${path} answered ${asked.status} ${asked.text}`)
    // A notice about something earlier may still be on its way.
    const link = linkIn(await this.mail.wait(email.trim().toLowerCase(), since, (mail) => linkIn(mail) !== null))!
    this.secret(link.token)
    return link
  }

  /** Asks for a code and reads it in the mail. */
  async code(browser: Browser, email: string) {
    const since = this.mail.mails.length
    const asked = await browser.post("/auth/sign-in/code", { email })
    if (asked.status !== 200) throw new Error(`The code was refused: ${asked.status} ${asked.text}`)
    const mail = await this.mail.wait(email.trim().toLowerCase(), since, (mail) => codeIn(mail) !== null)
    return codeIn(mail)!
  }

  /** Goes through a provider as `person`, and returns the callback's answer. */
  async through(browser: Browser, provider: string, person: Person = {}, options: Leaving = {}) {
    const { url, status, text } = await browser.leave(provider, options)
    if (!url || url.startsWith(this.origin)) throw new Error(`Start answered ${status} ${url ?? text}`)
    return browser.visit(this.providers.approve(url, person))
  }

  /** Makes a session older, so it is not fresh any more. */
  async age(userId: string, seconds: number) {
    await this.db`UPDATE auth_session SET created_at = created_at - ${seconds} WHERE user_id = ${userId}`
  }

  sessions(userId: string) {
    return this.db`SELECT * FROM auth_session WHERE user_id = ${userId}`
  }
}

type Leaving = { link?: boolean; redirect_url?: string }

/** A browser: keeps cookies, and says where a request comes from like a real one. */
export class Browser {
  jar = new Map<string, string>()

  constructor(
    private app: App,
    public address: string,
  ) {}

  async send(method: string, path: string, options: { json?: unknown; body?: any; headers?: Record<string, string | undefined> } = {}): Promise<Answer> {
    const headers = new Headers({ "x-forwarded-for": this.address })
    if (method !== "GET") {
      headers.set("origin", this.app.origin)
      headers.set("sec-fetch-site", "same-origin")
    }
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "))
    let body = options.body
    if ("json" in options) {
      headers.set("content-type", "application/json")
      body = JSON.stringify(options.json)
      const password = (options.json as any)?.password
      if (typeof password === "string") this.app.secret(password)
    }
    for (const [name, value] of Object.entries(options.headers ?? {}))
      value === undefined ? headers.delete(name) : headers.set(name, value)

    const url = new URL(path, this.app.origin)
    const res = await fetch(this.app.base + url.pathname + url.search, { method, headers, body, redirect: "manual" })
    const text = await res.text()
    if (res.status >= 500) throw new Error(`${method} ${path} answered ${res.status}: ${text}\n${this.app.output.slice(-2000)}`)
    const cookies = res.headers.getSetCookie().map(parseCookie)
    for (const cookie of cookies) {
      if (cookie.attributes["max-age"] === "0" || cookie.value === "") this.jar.delete(cookie.name)
      else {
        this.jar.set(cookie.name, cookie.value)
        this.app.secret(cookie.value)
      }
    }
    let json: any
    try { json = JSON.parse(text) } catch {}
    return { status: res.status, headers: res.headers, body: json, text, cookies }
  }

  get(path: string) {
    return this.send("GET", path)
  }
  /** Follows a link from another site, as when coming back from a provider. */
  visit(url: string) {
    return this.send("GET", url, { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } })
  }
  /** Clicks a link on one of the app's own pages. */
  click(path: string) {
    return this.send("GET", path, { headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } })
  }
  /** Sets off to a provider: `url` is where it sends this browser. */
  async leave(provider: string, { link, redirect_url }: Leaving = {}) {
    if (link) {
      const answer = await this.post(`/auth/providers/${provider}`, { redirect_url })
      return { ...answer, url: answer.body?.url as string }
    }
    const answer = await this.click(`/auth/sign-in/${provider}${redirect_url === undefined ? "" : `?redirect_url=${encodeURIComponent(redirect_url)}`}`)
    return { ...answer, url: answer.headers.get("location")! }
  }
  post(path: string, json: unknown = {}) {
    return this.send("POST", path, { json })
  }
  delete(path: string) {
    return this.send("DELETE", path)
  }

  signIn(email: string, password = PASSWORD) {
    return this.post("/auth/sign-in", { email, password })
  }
  async user() {
    return (await this.get("/auth")).body.user
  }
  /** The session cookie's value. */
  get token() {
    return this.jar.get("auth_session") ?? this.jar.get("__Host-auth_session")
  }
}

/** A phone app: keeps its token itself, has no use for cookies, and sends none of a browser's headers. */
export class Phone {
  token?: string
  browser: Browser
  private http: Browser

  constructor(
    private app: App,
    address: string,
  ) {
    this.browser = new Browser(app, address)
    this.http = new Browser(app, address)
  }

  async send(method: string, path: string, options: { json?: unknown; headers?: Record<string, string | undefined> } = {}) {
    const who = this.token ? { authorization: `Bearer ${this.token}` } : { "auth-client": "app" }
    const answer = await this.http.send(method, path, { ...options, headers: { origin: undefined, "sec-fetch-site": undefined, ...who, ...options.headers } })
    if (answer.cookies.length) throw new Error(`${method} ${path} gave an app a cookie: ${answer.cookies[0]!.name}`)
    if (typeof answer.body?.token === "string") {
      this.app.secret(answer.body.token)
      if (path !== "/auth/token") this.token = answer.body.token
    }
    return answer
  }
  get(path: string) {
    return this.send("GET", path)
  }
  post(path: string, json: unknown = {}) {
    return this.send("POST", path, { json })
  }
  delete(path: string) {
    return this.send("DELETE", path)
  }
  signIn(email: string, password = PASSWORD) {
    return this.post("/auth/sign-in", { email, password })
  }
  async user() {
    return (await this.get("/auth")).body.user
  }

  /** What an app makes anew for each visit, and what it shows of it. */
  secret() {
    const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")
    this.app.secret(verifier)
    return { verifier, challenge: new Bun.CryptoHasher("sha256").update(verifier).digest("base64url") }
  }

  /** Opens the phone's browser at the provider's page, as an app does, which no site has a part in. */
  open(provider: string, query: Record<string, string>, link = false, headers: Record<string, string> = { "sec-fetch-site": "none" }) {
    const path = `/auth/${link ? "providers" : "sign-in"}/${provider}?${new URLSearchParams(query)}`
    return this.browser.send("GET", path, { headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", ...headers } })
  }

  /** There and back. `back` is the address the phone hands to the app. */
  async through(provider: string, person: Person = {}, { link = false, redirect_url = APP_LINK } = {}) {
    const { verifier, challenge } = this.secret()
    const start = await this.open(provider, { redirect_url, code_challenge: challenge, code_challenge_method: "S256" }, link)
    const answer = await this.browser.visit(this.app.providers.approve(start.headers.get("location")!, person))
    const back = answer.headers.get("location")!
    const code = new URL(back).searchParams.get("code")
    if (code) this.app.secret(code)
    return { back, code, verifier, error: new URL(back).searchParams.get("error") }
  }
}

function parseCookie(line: string): SetCookie {
  const [pair = "", ...rest] = line.split(";")
  const cut = pair.indexOf("=")
  const attributes: Record<string, string> = {}
  for (const part of rest) {
    const [key = "", value = ""] = part.trim().split("=")
    attributes[key.toLowerCase()] = value
  }
  return { name: pair.slice(0, cut), value: pair.slice(cut + 1), attributes }
}

const keep = (from: Env, names: string[]) => Object.fromEntries(names.filter((n) => from[n]).map((n) => [n, from[n]]))

const freePort = () =>
  new Promise<number>((done) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => done(port))
    })
  })

async function newDatabase(levels: string[]) {
  const kind = DATABASE === "sqlite" ? "sqlite" : "postgres"
  const schema = levels.map((level) => readFileSync(join(import.meta.dir, `../../schema/${kind}/${level}.sql`), "utf8")).join("\n")
  let url: string
  let db: SQL
  let drop: () => Promise<void>
  if (kind === "sqlite") {
    const folder = mkdtempSync(join(tmpdir(), "authism-"))
    const file = join(folder, "test.db")
    drop = async () => rmSync(folder, { recursive: true, force: true })
    url = `file:${file}`
    db = new SQL({ adapter: "sqlite", filename: file })
    await db.unsafe("PRAGMA journal_mode = WAL")
    await db.unsafe("PRAGMA busy_timeout = 5000")
  } else {
    const name = `authism_${crypto.randomUUID().replaceAll("-", "")}`
    const asAdmin = async (statement: string) => {
      const admin = new SQL(DATABASE, { max: 1 })
      await admin.unsafe(statement)
      await admin.close()
    }
    await asAdmin(`CREATE DATABASE ${name}`)
    drop = () => asAdmin(`DROP DATABASE ${name} WITH (FORCE)`)
    const address = new URL(DATABASE)
    address.pathname = `/${name}`
    url = address.toString()
    db = new SQL(url, { max: 4, bigint: false })
  }
  try {
    await db.unsafe(schema)
  } catch (error) {
    await db.close()
    await drop()
    throw error
  }
  return { url, db, drop }
}

/** A server for this test file, stopped at the end. Its output is searched for secrets then. */
export async function startApp(changes: Env = {}): Promise<App> {
  if (RUNNING) return attach()
  const { app, env } = await prepare(changes)
  app.run({ ...env, ...changes })
  try {
    await app.ready()
  } catch (error) {
    // Nothing below is reached then, and its database would stay behind.
    await app.stop()
    throw error
  }
  afterAll(async () => {
    const leaked = app.leaked()
    await app.stop()
    if (leaked.length) throw new Error(`The server printed ${leaked.length} secret(s) it should keep to itself`)
  })
  return app
}

/** Level 2 is tested only when you say that your server has it. */
export const withOrganizations = process.env.AUTHISM_ORGANIZATIONS === "on"

/** True when a test needs to start its own server, and there is only a running one. */
export const onlyRunning = Boolean(RUNNING)

/** The tables of level 2 are there only when it is on: whatever needs them without it breaks. */
async function prepare(changes: Env) {
  if (!COMMAND) throw new Error("Say how to start the server: AUTHISM_CMD=… (see references/testing.md)")
  const [mail, providers, port, { url, db, drop }] = await Promise.all([
    new MailServer().start(), new Providers().start(), freePort(), newDatabase(["1-sign-in", ...(changes.AUTH_ORGANIZATIONS === "on" ? ["2-organizations"] : [])]),
  ])
  const app = new App(db, mail, providers, drop)
  return { app, env: settings(port, url, mail, providers) }
}

/** Runs the server with these settings and says how it ended, or that it kept running. */
export async function tryToStart(changes: Env) {
  const { app, env } = await prepare(changes)
  const process = app.run({ ...env, ...changes })
  const code = await Promise.race([process.exited, app.ready().then(() => null, () => process.exited)])
  const output = app.output
  await app.stop()
  return { code, output }
}

const FIXED = { mail: 4802, providers: 4801 }
let attached: Promise<App> | undefined
function attach() {
  return (attached ??= (async () => {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error("DATABASE_URL must name the database of the running server")
    const db = url.startsWith("file:") ? new SQL({ adapter: "sqlite", filename: url.slice(5) }) : new SQL(url)
    const app = new App(db, await new MailServer().start(FIXED.mail), await new Providers().start(FIXED.providers))
    app.base = app.origin = RUNNING!.replace(/\/$/, "")
    return app.ready()
  })())
}

/** The settings a server needs before the suite can use it while it runs. */
export function attachSettings() {
  const { DATABASE_URL, PORT, AUTH_URL, ...rest } = settings(
    3000, "", { port: FIXED.mail } as MailServer, { url: `http://127.0.0.1:${FIXED.providers}` } as Providers,
  )
  return rest
}
