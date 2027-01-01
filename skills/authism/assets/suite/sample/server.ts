// A small sign-in that isn't Authism, with other paths, other fields and other answers. It is here to test the tests.
// HOLES="endless,short" opens some holes on purpose: see holes.ts. HABITS are harmless, and may confuse a test. Never copy this into an app.
import { Database } from "bun:sqlite"

const holes = new Set((process.env.HOLES ?? "").split(","))
const hole = (name: string) => holes.has(name)
/** "greets" and "greets late": a mail after signing up, before or long after the next one. "crowded": a limit on all requests together.
 * "ticks": every answer holds the time and a number of its own. "locks": an account with too many guesses answers 423. */
const habits = new Set((process.env.HABITS ?? "").split(","))
const greets = habits.has("greets") ? 400 : habits.has("greets late") ? 2200 : 0
let asked = 0
const db = new Database(process.env.DB_FILE ?? ":memory:")
db.run(`CREATE TABLE IF NOT EXISTS people (nr INTEGER PRIMARY KEY, mail TEXT UNIQUE, pass_hash TEXT, proven INTEGER DEFAULT 0, google TEXT UNIQUE)`)
db.run(`CREATE TABLE IF NOT EXISTS tickets (ticket TEXT PRIMARY KEY, nr INTEGER)`)
db.run(`CREATE TABLE IF NOT EXISTS notes (note TEXT PRIMARY KEY, kind TEXT, mail TEXT)`)
type Person = { nr: number; mail: string; pass_hash: string | null; proven: number; google: string | null }

const SITE = process.env.SITE_URL ?? `http://localhost:${process.env.PORT ?? 4000}`
const COST = { algorithm: "argon2id", memoryCost: 8192, timeCost: 3 } as const
const NOBODY = await Bun.password.hash("nobody has this password", COST)
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex")
const digits = () => String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1e6).padStart(6, "0")
const sha = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex")
const byMail = (mail: string) => db.query<Person, [string]>("SELECT * FROM people WHERE mail = ?").get(mail)

/** How often something was tried. Ten times, then it waits a quarter of an hour. */
const tries = new Map<string, { n: number; until: number }>()
function count(key: string) {
  const old = tries.get(key)
  const now = old && old.until > Date.now() ? old : { n: 0, until: Date.now() + 900_000 }
  tries.set(key, { ...now, n: now.n + 1 })
}
const full = (key: string) => (tries.get(key)?.n ?? 0) >= 10 && tries.get(key)!.until > Date.now()

async function send(mail: string, subject: string, html: string) {
  await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { authorization: "Bearer pretend", "content-type": "application/json" },
    body: JSON.stringify({ from: "Sample <sample@example.com>", to: [mail], subject, html }),
  })
}

const answer = (status: number, body: object, headers: [string, string][] = []) => new Response(JSON.stringify(habits.has("ticks") ? { ...body, time: Date.now(), request: crypto.randomUUID() } : body), { status, headers: [["content-type", "application/json"], ...headers] })
const no = (status: number, problem: string) => answer(status, { problem })
const cookie = (value: string, age = 604800, name = "sid"): [string, string] =>
  ["set-cookie", `${name}=${value}; Path=/; Max-Age=${age}${hole("script") ? "" : "; HttpOnly"}; SameSite=${hole("everywhere") ? "None" : "Strict"}`]
const loose = (value: string, age = 600): [string, string] => ["set-cookie", `trip=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax`]
const cookies = (req: Request) => Object.fromEntries((req.headers.get("cookie") ?? "").split("; ").map((one) => one.split(/=(.*)/s)).filter(([name]) => name)) as Record<string, string>

function whoIs(req: Request) {
  const { sid } = cookies(req)
  if (!sid) return null
  if (hole("number")) return db.query<Person, [number]>("SELECT * FROM people WHERE nr = ?").get(Number(Buffer.from(sid, "base64").toString().split(":")[1]))
  return db.query<Person, [string]>("SELECT people.* FROM people JOIN tickets USING (nr) WHERE ticket = ?").get(sha(sid))
}
function enter(req: Request, nr: number): [string, string] {
  if (hole("number")) return cookie(Buffer.from(`person-number:${nr}`).toString("base64"))
  const ticket = (hole("keeps") && cookies(req).sid) || random()
  db.query("INSERT OR REPLACE INTO tickets VALUES (?, ?)").run(sha(ticket), nr)
  return cookie(ticket)
}
const about = (one: Person) => (hole("row") ? one : { nr: one.nr, mail: one.mail })
const note = (kind: string, mail: string, text: string) => db.query("INSERT OR REPLACE INTO notes VALUES (?, ?, ?)").run(sha(text), kind, mail)
const noteFor = (kind: string, text: string) => db.query<{ mail: string }, [string, string]>("SELECT mail FROM notes WHERE note = ? AND kind = ?").get(sha(text), kind)
const tooShort = (pass: unknown) => typeof pass !== "string" || (!hole("short") && pass.length < 8)

/** Whoever typed this address first never proved it. */
function turnOut({ nr }: Person) {
  db.query("DELETE FROM tickets WHERE nr = ?").run(nr)
  db.query("UPDATE people SET pass_hash = NULL WHERE nr = ?").run(nr)
}

type Body = Record<string, any>
const routes: Record<string, (req: Request, body: Body, url: URL) => Promise<Response> | Response> = {
  "GET /api/me": (req) => {
    const one = whoIs(req)
    return one ? answer(200, { person: about(one) }) : no(401, "not logged in")
  },
  "POST /api/join": async (req, { mail, pass }) => {
    if (typeof mail !== "string" || !/^\S+@\S+\.\S+$/.test(mail) || tooShort(pass)) return no(422, "check the form")
    const old = byMail(mail)
    if (old && !hole("retake")) return no(409, "there is an account")
    const hash = await Bun.password.hash(pass, COST)
    if (old) db.query("UPDATE people SET pass_hash = ? WHERE nr = ?").run(hash, old.nr)
    else db.query("INSERT INTO people (mail, pass_hash) VALUES (?, ?)").run(mail, hash)
    const one = byMail(mail)!
    if (greets) setTimeout(() => send(mail, "Is this you?", `<p>Welcome. <a href="${SITE}/hello?t=${random()}">Yes, it is</a>, or type ${digits()}.</p>`).catch(() => {}), greets)
    return answer(201, { person: about(one) }, [enter(req, one.nr)])
  },
  "POST /api/login": async (req, { mail, pass }) => {
    if (typeof mail !== "string" || typeof pass !== "string") return no(422, "check the form")
    const key = hole("forwarded") ? `login ${req.headers.get("x-forwarded-for")?.split(",")[0]}` : `login ${mail}`
    if (!hole("endless") && full(key)) return no(habits.has("locks") ? 423 : 429, "later")
    if (!hole("burst")) count(key)
    const one = hole("sql") ? db.query<Person, []>(`SELECT * FROM people WHERE mail = '${mail}'`).get() : byMail(mail)
    if (!one && hole("tells")) return no(401, "no such person")
    const right = hole("sql") && mail.includes("--") ? Boolean(one) : !one && hole("quick") ? false : await Bun.password.verify(pass, one?.pass_hash ?? NOBODY)
    if (hole("burst")) count(key)
    if (!one || !right) return no(401, "that is not right")
    tries.delete(key)
    return answer(200, { person: about(one) }, [enter(req, one.nr)])
  },
  "POST /api/leave": (req) => {
    if (!hole("stays")) db.query("DELETE FROM tickets WHERE ticket = ?").run(sha(cookies(req).sid ?? ""))
    return answer(200, { bye: true }, [cookie("", 0)])
  },
  "POST /api/lost": async (req, { mail }) => {
    if (typeof mail !== "string") return no(422, "check the form")
    if (hole("lost tells") && !byMail(mail)) return no(404, "no such person")
    const token = hole("six") ? digits() : random()
    const site = hole("host") ? `http://${req.headers.get("x-forwarded-host") ?? req.headers.get("host")}` : SITE
    if (byMail(mail)) {
      note("lost", mail, token)
      const sent = Bun.sleep(habits.has("greets") ? 700 : 0).then(() => send(mail, "A new password", `<p>Choose one: <a href="${site}/new?for=pass&amp;t=${token}">here</a></p>`))
      if (hole("lost waits")) await sent
      else sent.catch(() => {})
    }
    return answer(202, hole("lost hands") ? { token } : { sent: true })
  },
  "PUT /api/new": async (_, { t, secret }) => {
    const found = typeof t === "string" && noteFor("lost", t)
    if (!found || tooShort(secret)) return no(400, "that link is no good")
    const one = byMail(found.mail)!
    if (!hole("twice")) db.query("DELETE FROM notes WHERE kind = 'lost' AND mail = ?").run(one.mail)
    if (!hole("lost stays")) db.query("DELETE FROM tickets WHERE nr = ?").run(one.nr)
    db.query("UPDATE people SET proven = 1, pass_hash = ? WHERE nr = ?").run(await Bun.password.hash(secret, COST), one.nr)
    return answer(200, { changed: true })
  },
  "POST /api/change": async (req, { old, pass }) => {
    const one = whoIs(req)
    if (!one) return no(401, "not logged in")
    if (tooShort(pass) || typeof old !== "string" || !(await Bun.password.verify(old, one.pass_hash ?? NOBODY))) return no(400, "that is not right")
    if (!hole("change stays")) db.query("DELETE FROM tickets WHERE nr = ?").run(one.nr)
    db.query("UPDATE people SET pass_hash = ? WHERE nr = ?").run(await Bun.password.hash(pass, COST), one.nr)
    return answer(200, { changed: true }, [enter(req, one.nr)])
  },
  "POST /api/digits": (_, { mail }) => {
    if (typeof mail !== "string") return no(422, "check the form")
    const code = digits()
    if (byMail(mail)) {
      note("digits", mail, `${mail} ${code}`)
      send(mail, "Your digits", `<style>b { color: #123456 }</style><p>Type <b>${code}</b> to log in.</p>`).catch(() => {})
    }
    return answer(202, { sent: true })
  },
  "POST /api/digits/check": (req, { mail, code }) => {
    if (!hole("digits endless") && full(`digits ${mail}`)) return habits.has("crowded") ? no(400, "that is not right") : no(429, "later")
    count(`digits ${mail}`)
    if (!noteFor("digits", `${mail} ${code}`)) return no(400, "that is not right")
    if (!hole("digits twice")) db.query("DELETE FROM notes WHERE kind = 'digits' AND mail = ?").run(mail)
    const one = byMail(mail)!
    if (!one.proven && !hole("digits squatter")) turnOut(one)
    db.query("UPDATE people SET proven = 1 WHERE nr = ?").run(one.nr)
    return answer(200, {}, [enter(req, one.nr)])
  },
  "GET /api/with/google": (_, __, url) => {
    const next = url.searchParams.get("next") ?? "/"
    if (!hole("anywhere") && !/^\/[\w-]*$/.test(next)) return no(400, "that is no page of ours")
    const state = random()
    const query = new URLSearchParams({ client_id: process.env.G_ID ?? "", redirect_uri: `${SITE}/api/with/google/back`, response_type: "code", scope: "openid email", state })
    return new Response(null, { status: 302, headers: [["location", `https://accounts.google.com/o/oauth2/v2/auth?${query}`], loose(`${state}.${encodeURIComponent(next)}`)] })
  },
  "GET /api/with/google/back": async (req, _, url) => {
    const [state, next = "%2F"] = (cookies(req).trip ?? "").split(".")
    const { code } = Object.fromEntries(url.searchParams)
    const page = (path: string, more: [string, string][] = []) => new Response(null, { status: 302, headers: [["location", path], loose("", 0), ...more] })
    if (!code || (!hole("state") && (!state || state !== url.searchParams.get("state")))) return page("/login?problem=google")
    const got = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({ code, client_id: process.env.G_ID ?? "", client_secret: process.env.G_SECRET ?? "", redirect_uri: `${SITE}/api/with/google/back`, grant_type: "authorization_code" }) })
    if (!got.ok) return page("/login?problem=google")
    const { access_token } = await got.json() as Body
    const { sub, email, email_verified } = await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${access_token}` } })).json() as Body
    let one = db.query<Person, [string]>("SELECT * FROM people WHERE google = ?").get(sub)
    if (!one) {
      if (!email_verified && !hole("doubt")) return page("/login?problem=address")
      one = byMail(email)
      if (one && !one.proven && !hole("squatter")) turnOut(one)
      if (one) db.query("UPDATE people SET google = ?, proven = 1 WHERE nr = ?").run(sub, one.nr)
      else db.query("INSERT INTO people (mail, google, proven) VALUES (?, ?, 1)").run(email, sub)
      one = byMail(email)!
    }
    return page(decodeURIComponent(next), [enter(req, one.nr)])
  },
}

Bun.serve({
  hostname: "127.0.0.1", port: Number(process.env.PORT ?? 4000),
  async fetch(req) {
    if (habits.has("crowded") && ++asked > 40) return no(429, "too many requests")
    const url = new URL(req.url)
    const route = routes[`${req.method} ${url.pathname}`]
    if (!route) return no(404, "nothing here")
    let body: Body = {}
    if (req.method !== "GET") {
      const text = await req.text()
      const json = req.headers.get("content-type") === "application/json"
      if (!json && !hole("form")) return no(415, "JSON only")
      try { body = json || text.startsWith("{") ? JSON.parse(text || "{}") : Object.fromEntries(new URLSearchParams(text)) } catch { return no(400, "that is no JSON") }
    }
    const res = await route(req, body, url)
    const origin = req.headers.get("origin")
    if (hole("cors") && origin) {
      res.headers.set("access-control-allow-origin", origin)
      res.headers.set("access-control-allow-credentials", "true")
    }
    return res
  },
})
