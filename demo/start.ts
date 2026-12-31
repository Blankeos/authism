// Starts the demo: bun demo/start.ts [language]
//
// Your browser ──▶ this file ──▶ the backend, unchanged
//                     ├── the pages, plus the live panel
//                     └── pretend providers and mail
//
// The panel and everything pretend live here, in front of the backend and never inside it. A backend
// has no switch for them, and refuses pretend providers unless it runs on this machine without https.
import { Database } from "bun:sqlite"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import net from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { type Mail, MailServer } from "../suite/lib/mail"
import { PROVIDERS, Providers, providerSettings } from "../suite/lib/providers"
import { providerPage } from "./live/provider"
import { type SeenCookie, shortenBody, shortenCookie, shortenText } from "./live/shorten"

/** One line for each backend. `prepare` runs first when `needs` isn't there yet. */
const LANGUAGES: Record<string, { name: string; run: string; prepare?: string; needs?: string }> = {
  javascript: { name: "JavaScript", run: "bun src/server.ts", prepare: "bun install", needs: "node_modules" },
  // Nothing has this name, so it is built at every start and never an old one. Go only builds what changed.
  go: { name: "Go", run: "./server", prepare: "go build -o server .", needs: "a build of this moment" },
  rust: { name: "Rust", run: "target/release/authism", prepare: "cargo build --quiet --release --target-dir target", needs: "a build of this moment" },
  blood: { name: "Blood", run: "./authism", prepare: "blood build authism.main -o authism", needs: "a build of this moment" },
}

const root = resolve(import.meta.dir, "..")
const chosen = process.argv[2] ?? "javascript"
const language = Object.hasOwn(LANGUAGES, chosen) ? LANGUAGES[chosen]! : stop(`There is no "${chosen}" here. Try: ${Object.keys(LANGUAGES).join(", ")}`)
if (process.env.NODE_ENV === "production") stop("This is a demo with pretend sign-ins. It doesn't run with NODE_ENV=production.")
const folder = join(root, chosen)

if (language.prepare && !existsSync(join(folder, language.needs ?? ""))) {
  console.log(`Getting ${language.name} ready…`)
  if (await Bun.spawn(["sh", "-c", language.prepare], { cwd: folder, stdout: "ignore", stderr: "inherit" }).exited) stop(`"${language.prepare}" failed in ${chosen}/`)
}

// ---- The pretend services and an empty database ----------------------------------------------

const port = await firstFree(Number(process.env.DEMO_PORT) || 4420)
const backendPort = await firstFree(0)
const origin = `http://localhost:${port}`

/** `DEMO_PROVIDERS=all`, or a few by name. These show each kind: sure of the email, sometimes sure, and never telling it. */
const wanted = process.env.DEMO_PROVIDERS || "google,github,roblox"
const shown = wanted === "all" ? Object.keys(PROVIDERS) : wanted.split(",")
for (const one of shown) if (!Object.hasOwn(PROVIDERS, one)) stop(`There is no provider "${one}". Try: ${Object.keys(PROVIDERS).join(", ")}`)
const providers = await new Providers().start()
providers.page = providerPage(providers)
const mail = await new MailServer().start()

const scratch = mkdtempSync(join(tmpdir(), "authism-demo-"))
const database = new Database(join(scratch, "demo.db"), { create: true })
database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000")
for (const level of ["1-sign-in", "2-organizations"]) database.exec(readFileSync(join(root, `schema/sqlite/${level}.sql`), "utf8"))

// ---- The backend, with its own settings: only AUTH_CONFIRM_EMAIL and AUTH_LINK_BY_EMAIL are yours ---------------------------------

const { PATH = "", HOME = "" } = process.env
const backend = Bun.spawn(["sh", "-c", `exec ${language.run}`], {
  cwd: folder,
  stdin: "ignore",
  stdout: "ignore",
  stderr: "inherit",
  env: {
    PATH, HOME,
    PORT: String(backendPort),
    AUTH_URL: origin,
    AUTH_TRUSTED_PROXIES: "1",
    AUTH_CONFIRM_EMAIL: process.env.AUTH_CONFIRM_EMAIL || "on",
    AUTH_LINK_BY_EMAIL: process.env.AUTH_LINK_BY_EMAIL || "on",
    AUTH_CODE_KEY: crypto.getRandomValues(Buffer.alloc(32)).toString("base64"),
    AUTH_ORGANIZATIONS: "on",
    DATABASE_URL: `file:${join(scratch, "demo.db")}`,
    ...Object.fromEntries(Object.entries(providerSettings(providers.url)).filter(([name]) => name === "AUTH_TEST_PROVIDERS" || shown.some((one) => name.startsWith(`${one.toUpperCase()}_`)))),
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String(mail.port), SMTP_TLS: "none", SMTP_FROM: "Authism demo <demo@example.com>",
  },
})
const backendUrl = `http://127.0.0.1:${backendPort}`

let stopping = false
function finish(code = 0): never {
  stopping = true
  backend.kill()
  database.close()
  rmSync(scratch, { recursive: true, force: true })
  process.exit(code)
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => finish())
void backend.exited.then((code) => {
  if (stopping) return
  console.error(`The ${language.name} backend stopped by itself (${code}).`)
  finish(1)
})

// ---- What the panel is told ------------------------------------------------------------------

type Visit = {
  kind: "visit"; id: number; at: number; by: string | null; method: string; path: string; status: number
  sent: { cookies: string[]; body: unknown }
  got: { location: string | null; wait: number | null; body: unknown; cookies: SeenCookie[] }
}
type Letter = { kind: "mail"; id: number; at: number; to: string; subject: string }

const history: (Visit | Letter)[] = []
const mails = new Map<number, Mail>()
/** Who listens, and in which browser. */
const listeners = new Map<ReadableStreamDefaultController<string>, string | null>()
const run = crypto.randomUUID()
let count = 0

function tell(event: Visit | Letter) {
  history.push(event)
  if (history.length > 200) history.shift()
  for (const [listener, browser] of listeners) listener.enqueue(`data: ${JSON.stringify(seenFrom(browser, event))}\n\n`)
}

/** The panel's own cookie, so it can tell two browsers apart. The backend never gets it. */
const BROWSER = /(?:^|;\s*)authism_demo=([\w-]+)/
const browserOf = (req: Request) => BROWSER.exec(req.headers.get("cookie") ?? "")?.[1] ?? null
function seenFrom(browser: string | null, event: Visit | Letter) {
  if (event.kind === "mail") return event
  const { by, ...visit } = event
  return { ...visit, elsewhere: by !== browser }
}

/** Another site may send things here, but may not write on the panel. Coming back from a provider is fine. */
function fromAnotherSite(req: Request) {
  const opened = req.method === "GET" && req.headers.get("sec-fetch-dest") === "document"
  return req.headers.get("sec-fetch-site") === "cross-site" && !opened
}

mail.onMail = (letter) => {
  const id = ++count
  mails.set(id, letter)
  tell({ kind: "mail", id, at: Date.now(), to: letter.to, subject: letter.subject })
}

/** Passes a request on to the backend and back, unchanged, and notes what went by. */
async function passOn(req: Request, address: string): Promise<Response> {
  const { pathname, search } = new URL(req.url)
  const headers = new Headers(req.headers)
  headers.set("x-forwarded-for", address)
  headers.delete("accept-encoding")
  const sentCookies = (req.headers.get("cookie") ?? "").split(";").map((one) => one.trim()).filter((one) => one && !one.startsWith("authism_demo="))
  if (sentCookies.length) headers.set("cookie", sentCookies.join("; "))
  else headers.delete("cookie")
  const body = req.body ? await req.arrayBuffer() : undefined
  const res = await fetch(backendUrl + pathname + search, { method: req.method, headers, body, redirect: "manual" })
  const answer = await res.text()
  const cookies = res.headers.getSetCookie()
  const location = res.headers.get("location")
  if (!fromAnotherSite(req)) tell({
    kind: "visit", id: ++count, at: Date.now(), by: browserOf(req), method: req.method, path: shortenText(pathname + search), status: res.status,
    sent: {
      cookies: sentCookies.filter((one) => /^auth_(session|flow|code)=/.test(one)).map((one) => {
        const { name, value } = shortenCookie(one)
        return `${name}=${value}`
      }),
      body: body ? shortenBody(new TextDecoder().decode(body)) : null,
    },
    got: { location: location && shortenText(location), wait: Number(res.headers.get("retry-after")) || null, body: shortenBody(answer), cookies: cookies.map(shortenCookie) },
  })
  return new Response(answer, { status: res.status, headers: res.headers })
}

/** As if everybody had been away: every time in the database moves back. */
function skip(minutes: number) {
  const seconds = minutes * 60
  const columns = {
    auth_session: ["created_at", "last_used_at", "expires_at"], auth_token: ["created_at", "expires_at"], auth_flow: ["expires_at"], auth_limit: ["resets_at"],
    auth_invitation: ["created_at", "expires_at"],
  }
  database.transaction(() => {
    for (const [table, names] of Object.entries(columns)) database.exec(`UPDATE ${table} SET ${names.map((name) => `${name} = ${name} - ${seconds}`).join(", ")}`)
  })()
}

// ---- The address you open --------------------------------------------------------------------

const PANEL = `<aside id="live" aria-label="What just happened"></aside>
<link rel="stylesheet" href="/demo-live/panel.css">
<script type="module" src="/demo-live/panel.js"></script>`
const POLICY = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
}
const site = join(import.meta.dir, "site")
const siteFiles = new Set(readdirSync(site).map((name) => `/${name}`))
const cake = new Bun.Transpiler({ loader: "ts" }).transformSync(readFileSync(join(root, "cake/art.ts"), "utf8"))

async function answer(req: Request, server: Bun.Server<undefined>): Promise<Response> {
  const { pathname } = new URL(req.url)
  // Another site can point its own name at this machine; it still can't make the browser say "localhost".
  if (req.headers.get("host") !== `localhost:${port}`) return new Response(`Open ${origin}`, { status: 421 })
  if (pathname === "/auth" || pathname.startsWith("/auth/")) return passOn(req, server.requestIP(req)?.address ?? "127.0.0.1")
  if (pathname.startsWith("/demo-live/")) return live(req, pathname.slice("/demo-live/".length), server)
  if (siteFiles.has(pathname) && pathname !== "/index.html") return new Response(Bun.file(site + pathname), { headers: POLICY })
  const page = await Bun.file(join(site, "index.html")).text()
  const headers = new Headers({ ...POLICY, "Content-Type": "text/html; charset=utf-8" })
  if (!browserOf(req)) headers.set("Set-Cookie", `authism_demo=${crypto.randomUUID()}; Path=/; HttpOnly; SameSite=Lax`)
  return new Response(page.replace("</body>", `${PANEL}\n</body>`), { headers })
}

function live(req: Request, name: string, server: Bun.Server<undefined>): Response {
  const script = { ...POLICY, "Content-Type": "text/javascript; charset=utf-8" }
  if (name === "panel.js") return new Response(Bun.file(join(import.meta.dir, "live/panel.js")), { headers: script })
  if (name === "panel.css") return new Response(Bun.file(join(import.meta.dir, "live/panel.css")), { headers: POLICY })
  if (name === "cake.js") return new Response(cake, { headers: script })
  if (name === "events") {
    server.timeout(req, 0)
    let mine: ReadableStreamDefaultController<string>
    const stream = new ReadableStream<string>({
      start(controller) {
        mine = controller
        listeners.set(mine, browserOf(req))
        mine.enqueue(`event: start\ndata: ${JSON.stringify({ run, language: language.name, providers: Object.fromEntries(Object.entries(PROVIDERS).map(([id, { name }]) => [id, name])), history: history.map((one) => seenFrom(browserOf(req), one)) })}\n\n`)
      },
      cancel: () => void listeners.delete(mine),
    })
    return new Response(stream.pipeThrough(new TextEncoderStream()), { headers: { ...POLICY, "Content-Type": "text/event-stream" } })
  }
  const letter = mails.get(Number(/^mail\/(\d+)$/.exec(name)?.[1]))
  if (letter)
    return new Response(letter.html.replaceAll("<a ", '<a target="_top" '), {
      headers: { ...POLICY, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" },
    })
  if (name === "skip" && req.method === "POST" && req.headers.get("sec-fetch-site") === "same-origin") {
    skip(20)
    return Response.json({ ok: true })
  }
  return new Response("Not found", { status: 404 })
}

const fetchAnswer = (req: Request, server: Bun.Server<undefined>) =>
  answer(req, server).catch(() => Response.json({ error: { code: "internal", message: "The backend didn't answer." } }, { status: 502 }))
Bun.serve({ hostname: "127.0.0.1", port, fetch: fetchAnswer })
// Some browsers try ::1 first for "localhost".
try {
  Bun.serve({ hostname: "::1", port, fetch: fetchAnswer })
} catch {}

for (let tries = 0; !(await fetch(`${backendUrl}/auth/methods`).then((res) => res.ok, () => false)); tries++) {
  if (tries > 400) {
    console.error(`The ${language.name} backend didn't answer within 40 seconds.`)
    finish(1)
  }
  await Bun.sleep(100)
}
console.log(`
  Authism demo, answered by ${language.name}

  Open  ${origin}/sign-up

  Providers and mail are pretend. Everything is deleted when you stop it with Ctrl+C.
`)

function stop(why: string): never {
  console.error(why)
  process.exit(1)
}

/** This port if nobody has it on either side of localhost, or the next one that is free. */
async function firstFree(wanted: number): Promise<number> {
  const isFree = (hostname: string, port: number) =>
    new Promise<number | null>((done) => {
      const server = net.createServer().once("error", () => done(null))
      server.listen(port, hostname, () => {
        const { port } = server.address() as net.AddressInfo
        server.close(() => done(port))
      })
    })
  for (let port = wanted; port < wanted + 50; port++) {
    const free = await isFree("127.0.0.1", port)
    if (free && (wanted === 0 || (await isFree("::1", port)) !== null)) return free
  }
  return stop(`No free port from ${wanted}. Set DEMO_PORT.`)
}
