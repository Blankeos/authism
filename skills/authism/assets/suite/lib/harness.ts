// Starts the server under test with an empty database, pretend mail and pretend providers.
import { SQL } from "bun"
import { afterAll } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { AUTHISM, NotChecked, Stop, config, translate } from "./config"
import { MailServer, codeIn, linkIn } from "./mail"
import { type Place, envFiles, instead } from "./proof"
import { ALL, type Person, Providers, need, providerSettings } from "./providers"

export { linkIn } from "./mail"
export type { Person } from "./providers"

const COMMAND = process.env.AUTHISM_CMD
const FOLDER = process.env.AUTHISM_DIR ?? process.cwd()
/** `sqlite`, or the address of a PostgreSQL server where databases may be made. */
const DATABASE = process.env.AUTHISM_DATABASE ?? "sqlite"
const HAS_ENV_FILE = existsSync(join(FOLDER, ".env"))
/** An app that isn't Authism makes its own. */
const OWN_TABLES = !AUTHISM
/** Every name in references/settings.md but PORT. */
const SETTINGS = [
  "DATABASE_URL", "AUTH_URL", "AUTH_CONFIRM_EMAIL", "AUTH_LINK_BY_EMAIL", ...Object.keys(providerSettings("", ALL)),
  "SMTP_HOST", "SMTP_FROM", "SMTP_PORT", "SMTP_TLS", "SMTP_USER", "SMTP_PASSWORD", "AUTH_TRUSTED_PROXIES",
  "AUTH_TOKEN_KEY", "AUTH_TOKEN_AUDIENCE", "AUTH_CODE_KEY", "AUTH_APP_URLS", "AUTH_ORGANIZATIONS", "HOST",
]
/** Every provider off. */
export const NO_PROVIDERS = Object.fromEntries(Object.keys(providerSettings("", ALL)).map((name) => [name, undefined]))
/** A server that is running already, instead of a command. */
const RUNNING = process.env.AUTHISM_URL

export const PASSWORD = "a quiet river at dawn"
export const OTHER_PASSWORD = "seven green umbrellas"
export const DAY = 86400
export const now = () => Math.floor(Date.now() / 1000)

/** Looks again until there is something, or the time is up. A fixed wait is too short on a busy machine. */
export async function until<T>(look: () => T | Promise<T>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const found = await look()
    if (found || Date.now() > end) return found
    await Bun.sleep(10)
  }
}

/** When the app last did something for us. A slow machine is no reason to call a test stuck. */
export const last = { sign: Date.now() }

let count = Date.now() % 1e9
/** A new address each time, so tests never meet. */
export const newEmail = (name = "ana") => `${name}.${(count++).toString(36)}@example.com`
export const newId = () => String(count++)
const newAddress = () => `10.${crypto.getRandomValues(new Uint8Array(3)).join(".")}`

const LINK = "https://phone.example.com/signed-in"
/** Where the pretend phone app waits. One of the two is a link that only it can open, the other an address of its own making. */
export const APP_LINK = config.app_url ?? LINK
export const APP_OTHER = APP_LINK.startsWith("https:") ? "com.example.phone:/signed-in" : LINK

/** Calls to well-known providers and mail services come to the pretend ones, in an app that runs on Node or Bun. */
const rerouted = (url: string): Env => {
  const file = join(import.meta.dir, "reroute.mjs")
  return { AUTHISM_REROUTE: url, NODE_OPTIONS: `--import=${pathToFileURL(file)}`, BUN_OPTIONS: `--preload=${file}` }
}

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
    AUTH_APP_URLS: `${APP_LINK}, ${APP_OTHER}`,
  }
}

export class App {
  /** Where requests go. */
  base = ""
  /** What the server believes its address is. */
  origin = ""
  /** What the server has printed. */
  get output() {
    if (RUNNING) throw new NotChecked("reads what the app prints, which this run can't see")
    return this.printed
  }
  private printed = ""
  /** Settings of the app's own that led to something real. It gets others instead. */
  kept: string[] = []
  private secrets = new Set<string>()
  private env: Env = {}
  private process?: Bun.Subprocess<"ignore", "pipe", "pipe">
  private logs: ReadableStreamDefaultReader<Uint8Array>[] = []
  private read: Promise<unknown> = Promise.resolve()

  constructor(
    private tables: SQL | undefined,
    public mail: MailServer,
    public providers: Providers,
    private dropDatabase = async () => {},
    /** A folder that is gone afterwards, for an app that keeps its database in a file of its own naming. */
    public folder = "",
  ) {}

  /** Whether there is a database to look into. */
  get seen() {
    return this.tables !== undefined
  }

  get db(): SQL {
    if (!this.tables) throw new NotChecked("looks into the database, which this run can't reach")
    return this.tables
  }

  run(env: Env) {
    last.sign = Date.now()
    this.env = env
    this.origin = env.AUTH_URL ?? `http://localhost:${env.PORT}`
    this.base = `http://127.0.0.1:${env.PORT}`
    const full: Env = { ...(AUTHISM ? keep(process.env, ["PATH", "HOME", "TMPDIR", "SystemRoot"]) : notOurs(process.env)), ...env }
    // Empty counts as not set, and keeps the app's own .env from filling it in.
    if (HAS_ENV_FILE) for (const name of SETTINGS) full[name] ??= ""
    const other = instead({ ...(AUTHISM ? {} : notOurs(process.env)), ...envFiles(FOLDER) }, { ...(HAS_ENV_FILE && Object.fromEntries(SETTINGS.map((name) => [name, ""]))), ...env }, { folder: this.folder, services: this.providers.url, mailPort: String(this.mail.port) })
    this.kept = Object.keys(other).filter((name) => !name.startsWith("AWS_") || name === "AWS_ACCESS_KEY_ID")
    Object.assign(full, other)
    // A single command takes the shell's place, so that it hears SIGTERM itself.
    const single = !/[;&|\n]/.test(COMMAND!)
    this.process = Bun.spawn(["sh", "-c", single ? `exec env ${COMMAND}` : COMMAND!], {
      cwd: FOLDER, env: full, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true,
    })
    running.add(this.process.pid)
    this.logs = [this.process.stdout, this.process.stderr].map((stream) => stream.getReader())
    this.read = Promise.all(this.logs.map((log) => this.collect(log)))
    return this.process
  }

  private async collect(log: ReadableStreamDefaultReader<Uint8Array>) {
    const decoder = new TextDecoder()
    for (let part = await log.read(); !part.done; part = await log.read()) this.printed += decoder.decode(part.value, { stream: true })
  }

  /** Its last words may still be on their way when it has ended. Something it started may hold the line, so not for ever. */
  private lastWords() {
    return Promise.race([this.read, Bun.sleep(5000)])
  }

  /** Waits for a whole line with this in it, printed after the first `since` characters. An answer may be here before it. */
  async said(words: string, since = 0) {
    const line = () => {
      const text = this.output.slice(since)
      const at = text.indexOf(words)
      return at >= 0 && text.includes("\n", at)
    }
    if (!(await until(line))) throw new Error(`It never printed ${words ? `"${words}"` : "anything"}`)
  }

  /** Nobody reads what it prints any more, as when the program that kept its log ended. */
  async deafen() {
    await Promise.all(this.logs.map((log) => log.cancel()))
  }

  /** Waits until it answers. `anything` will do when its paths aren't known yet. */
  async ready(anything = false) {
    const started = Date.now()
    const deadline = started + (AUTHISM ? 50_000 : 90_000)
    const { path } = translate("GET", AUTHISM ? "/auth/methods" : "/auth")
    let last = "nothing"
    while (Date.now() < deadline) {
      if (this.process && this.process.exitCode !== null) {
        await this.lastWords()
        throw new Stop(`The app stopped by itself:\n${this.output.slice(-3000)}${this.without()}`)
      }
      const status = await fetch(this.base + path, { redirect: "manual" }).then((res) => res.status, () => 0)
      if (anything ? status : AUTHISM ? status === 200 : status && status < 500 && status !== 404) return this
      if (status) last = String(status)
      // It is up, and this isn't one of its pages.
      if (status === 404 && Date.now() > started + (AUTHISM ? 3000 : 10_000)) break
      await Bun.sleep(25)
    }
    throw new Stop(last === "404"
      ? `The app runs, but GET ${path} answers 404. ${AUTHISM ? `Is Authism under another path? Set "path". Is this another sign-in? Set "authism" to false.` : `Where does it say who is signed in? Set "path", and "/" in "routes".`}`
      : RUNNING ? `GET ${path} at ${this.base} answers ${last}. Does the app run?`
      : `GET ${path} at ${this.base} answers ${last}. The app must listen on 127.0.0.1, at the port in PORT.\n${this.output.slice(-3000)}${this.without()}`)
  }

  /** Why an app may not work here, for whoever reads that it doesn't. */
  without() {
    return this.kept.length ? `\nThese settings lead to something real, so the app got made-up ones: ${this.kept.join(", ")}. Does it need one of them? Give it one that may be used up, in "start".` : ""
  }

  /** The app's processes and the database they were given. */
  get place(): Place {
    return { group: this.process!.pid, folder: this.folder, url: this.env.DATABASE_URL!, ask: DATABASE === "sqlite" ? undefined : async (query) => this.db.unsafe(query) }
  }

  /** Whatever must never turn up in the server's output. */
  secret(value: string, least = 20) {
    if (value.length >= least) this.secrets.add(value)
  }

  leaked() {
    return [...this.secrets, ...this.providers.secrets].filter((s) => this.printed.includes(s))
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
    await this.process?.exited
    await this.lastWords()
  }

  /** The same database, started again with other settings. */
  async restart(changes: Env, anything = false) {
    await this.end()
    this.run({ ...this.env, ...changes })
    return this.ready(anything)
  }

  private async end() {
    if (!this.process) return
    kill(this.process.pid)
    await this.process.exited
    await this.lastWords()
  }

  async stop() {
    await this.end()
    await this.tables?.close()
    await this.dropDatabase()
    this.mail.stop()
    this.providers.stop()
  }

  /** The app started anew, with nothing in it: nobody it knows, and nothing counted. */
  async fresh() {
    if (RUNNING) return
    await this.end()
    await this.tables?.close()
    await this.dropDatabase()
    const next = await newDatabase([])
    Object.assign(this, { tables: next.db, dropDatabase: next.drop, folder: next.folder })
    this.printed = ""
    this.run({ ...this.env, DATABASE_URL: next.url, THROWAWAY: next.folder })
    await this.ready()
  }

  browser(address = newAddress()) {
    return new Browser(this, address)
  }

  /** The app on someone's phone. `browser` is the phone's own, with its own cookies. */
  phone(address = newAddress()) {
    return new Phone(this, address)
  }

  /** Asks while a change to the same rows is under way: whoever asks sees the rows as they were, then waits. */
  async during<T>(change: (tx: SQL) => Promise<unknown>, ask: () => Promise<T>, come = () => this.waiting()) {
    let asked: Promise<T>
    await this.db.begin(async (tx) => {
      await change(tx)
      asked = ask()
      asked.catch(() => {})
      // SQLite doesn't say who waits.
      await (this.db.options.adapter === "sqlite" ? Bun.sleep(200) : until(come, 5000))
    })
    return asked!
  }

  /** Whether so many of its questions to PostgreSQL wait for somebody else's change. */
  async waiting(many = 1) {
    const [{ n }] = await this.db`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
    return Number(n) >= many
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

  /** Whether nothing came to this address. A mail that is asked for now arrives after one that was on its way. */
  async noMail(to: string, since = 0) {
    await this.code(this.browser(), newEmail("later"))
    await Bun.sleep(100)
    return !this.mail.mails.slice(since).some((mail) => mail.to === to)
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

  async send(asked: string, where: string, options: { json?: unknown; body?: any; headers?: Record<string, string | undefined> } = {}): Promise<Answer> {
    const { method, path, json: fields } = translate(asked, where, options.json)
    const headers = new Headers({ "x-forwarded-for": this.address })
    if (method !== "GET") {
      headers.set("origin", this.app.origin)
      headers.set("sec-fetch-site", "same-origin")
    }
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "))
    let body = options.body
    if ("json" in options) {
      headers.set("content-type", config.form ? "application/x-www-form-urlencoded" : "application/json")
      body = config.form ? new URLSearchParams(fields as Record<string, string>).toString() : JSON.stringify(fields)
      const password = (options.json as any)?.password
      if (typeof password === "string") this.app.secret(password)
    }
    for (const [name, value] of Object.entries(options.headers ?? {}))
      value === undefined ? headers.delete(name) : headers.set(name, value)

    const url = new URL(path, this.app.origin)
    const res = await fetch(this.app.base + url.pathname + url.search, { method, headers, body, redirect: "manual" })
    const text = await res.text()
    last.sign = Date.now()
    if (res.status >= 500 && AUTHISM) throw new Error(`${method} ${path} answered ${res.status}: ${text}\n${RUNNING ? "" : this.app.output.slice(-2000)}`)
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
    need(provider)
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
    return this.jar.get(config.cookie ?? "auth_session") ?? this.jar.get("__Host-auth_session")
  }
  set token(value: string | undefined) {
    if (value) this.jar.set(config.cookie ?? "auth_session", value)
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
  async open(provider: string, query: Record<string, string>, link = false, headers: Record<string, string> = { "sec-fetch-site": "none" }) {
    need(provider)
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

/** Every server that runs, with whatever it started. None may outlive the tests. */
const running = new Set<number>()
function kill(pid: number) {
  running.delete(pid)
  try { process.kill(-pid, "SIGKILL") } catch {} // Gone already.
}
const killAll = () => running.forEach(kill)
process.on("exit", killAll)
/** The databases that are still there. */
const made = new Set<() => Promise<void>>()
export async function stopAll() {
  killAll()
  await Promise.all([...made].map((drop) => drop()))
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130))

const notOurs = (from: Env) => Object.fromEntries(Object.entries(from).filter(([name]) => !name.startsWith("AUTHISM_")))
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
  const folder = mkdtempSync(join(tmpdir(), "authism-"))
  const clean = () => rmSync(folder, { recursive: true, force: true })
  // Whoever comes first drops it: the test, or the end of a file that failed halfway.
  const once = (work: () => Promise<void>) => {
    const drop = async () => void (made.delete(drop) && (await work()))
    made.add(drop)
    return drop
  }
  const schema = levels.map((level) => readFileSync(join(import.meta.dir, `../../schema/${kind}/${level}.sql`), "utf8")).join("\n")
  let url: string
  let db: SQL
  let drop: () => Promise<void>
  if (kind === "sqlite") {
    const file = join(folder, "test.db")
    drop = once(async () => clean())
    url = `file:${file}`
    // Left alone, a database that isn't ours to fill has no file until the app makes one.
    if (!levels.length) return { url, db: undefined, drop, folder }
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
    drop = once(() => asAdmin(`DROP DATABASE ${name} WITH (FORCE)`).finally(clean))
    const address = new URL(DATABASE)
    address.pathname = `/${name}`
    url = address.toString()
    db = new SQL(url, { max: 4, bigint: false })
  }
  try {
    if (levels.length) await db.unsafe(schema)
  } catch (error) {
    await db.close()
    await drop()
    throw error
  }
  return { url, db, drop, folder }
}

/** Where this app has one of our paths. */
export const at = (path: string) => translate("GET", path).path

/** A server that runs, for whoever stops it. */
export async function open(changes: Env = {}, anything = false, levels?: string[]): Promise<App> {
  if (RUNNING) return attach(anything)
  const { app, env } = await prepare(changes, levels)
  app.run({ ...env, ...changes })
  try {
    await app.ready(anything)
  } catch (error) {
    // Nothing below is reached then, and its database would stay behind.
    await app.stop()
    throw error
  }
  return app
}

/** A server for this test file, stopped at the end. Its output is searched for secrets then. */
export async function startApp(changes: Env = {}): Promise<App> {
  const app = await open(changes)
  if (RUNNING) return app
  afterAll(async () => {
    await app.stop()
    const leaked = AUTHISM ? app.leaked() : []
    if (leaked.length) throw new Error(`The server printed ${leaked.length} secret(s) it should keep to itself`)
  })
  return app
}

/** Level 2 is tested only when you say that your server has it. */
export const withOrganizations = process.env.AUTHISM_ORGANIZATIONS === "on"

/** SQLite has one writer at a time, so some races can't happen there. */
export const onSqlite = RUNNING ? process.env.DATABASE_URL?.startsWith("file:") !== false : DATABASE === "sqlite"

/** True when a test needs to start its own server, and there is only a running one. */
export const onlyRunning = Boolean(RUNNING)

/** What the pretend providers have to know about an app that isn't Authism. */
function hook(mail: MailServer, providers: Providers, origin: string) {
  providers.mail = (body, form) => mail.take(body, form)
  providers.registered = (name) => origin + at(`/auth/sign-in/${name}/callback`)
}

/** The tables of level 2 are there only when it is on: whatever needs them without it breaks. */
const tablesFor = (changes: Env) => (OWN_TABLES ? [] : ["1-sign-in", ...(changes.AUTH_ORGANIZATIONS === "on" ? ["2-organizations"] : [])])

async function prepare(changes: Env, levels = tablesFor(changes)) {
  if (!COMMAND) throw new Error("Say how to start the server: AUTHISM_CMD=… (see references/testing.md)")
  const [mail, providers, port, { url, db, drop, folder }] = await Promise.all([
    new MailServer().start(), new Providers().start(), freePort(), newDatabase(levels),
  ])
  const app = new App(db, mail, providers, drop, folder)
  hook(mail, providers, `http://localhost:${port}`)
  const env = settings(port, url, mail, providers)
  return { app, env: AUTHISM ? env : { ...env, THROWAWAY: folder, AUTH_TRUSTED_PROXIES: undefined, MAIL_SERVICE: `${providers.url}/mail`, ...rerouted(providers.url) } }
}

/** Runs the server with these settings and says how it ended, or that it kept running. */
export async function tryToStart(changes: Env) {
  const { app, env } = await prepare(changes)
  const process = app.run({ ...env, ...changes })
  const code = await Promise.race([process.exited, app.ready().then(() => null, () => process.exited)])
  await app.stop()
  return { code, output: app.output }
}

const FIXED = { mail: 4802, providers: 4801 }
let attached: Promise<App> | undefined
function attach(anything = false) {
  return (attached ??= (async () => {
    const url = process.env.DATABASE_URL
    // As the app reads it: from the folder where the command was typed.
    const file = url?.startsWith("file:") ? resolve(FOLDER, url.slice(5).replace(/^\/\/(?=\/)/, "").replace(/\?.*$/, "")) : undefined
    if (AUTHISM && file && !existsSync(file)) throw new Stop(`There is no database at ${file}, where DATABASE_URL points. Give the same one as the app has, and start the app first.`)
    const db = !url || !AUTHISM ? undefined : file ? new SQL({ adapter: "sqlite", filename: file }) : new SQL(url)
    if (file) await db?.unsafe("PRAGMA busy_timeout = 5000")
    const app = new App(db, await new MailServer().start(FIXED.mail), await new Providers().start(FIXED.providers))
    app.base = app.origin = RUNNING!.replace(/\/$/, "")
    hook(app.mail, app.providers, app.origin)
    return app.ready(anything)
  })())
}

/** The settings a server needs before the suite can use it while it runs. */
export function attachSettings() {
  const { DATABASE_URL, PORT, AUTH_URL, ...rest } = settings(
    3000, "", { port: FIXED.mail } as MailServer, { url: `http://127.0.0.1:${FIXED.providers}` } as Providers,
  )
  return AUTHISM ? rest : { ...rest, AUTH_TRUSTED_PROXIES: undefined, MAIL_SERVICE: `${rest.AUTH_TEST_PROVIDERS}/mail`, ...rerouted(rest.AUTH_TEST_PROVIDERS!) }
}
