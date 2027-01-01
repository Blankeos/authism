// Keeps an app's real database and its real mail service out of a test, and proves it before anything else happens.
import { SQL } from "bun"
import { Database } from "bun:sqlite"
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync } from "node:fs"
import { join, sep } from "node:path"
import { type Config, Stop } from "./config"

type Env = Record<string, string | undefined>

/** What the .env files in the app's folder set. The later file wins. */
export function envFiles(folder: string): Record<string, string> {
  const files = readdirSync(folder).filter((file) => /^\.env(\.(local|development|production))*$/.test(file)).sort()
  return Object.fromEntries(files.flatMap((file) => [...readFileSync(join(folder, file), "utf8").matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)[ \t]*=[ \t]*(?:"([^"]*)"|'([^']*)'|([^\n#]*))/gm)]
    .map(([, name, double, single, bare]) => [name!, (double ?? single ?? bare ?? "").trim()] as const)))
}

const SERVER = /^(postgres(ql)?|mysql2?|mariadb|mongodb(\+srv)?|rediss?|libsql|sqlserver|mssql|cockroachdb|amqps?):\/\//i
const HOSTED = /^(https?|wss?):\/\/[^/]*\.(supabase\.co|turso\.io|upstash\.io|neon\.tech|firebaseio\.com|psdb\.cloud)\b/i
const DATABASE_FILE = /^(file:|sqlite:(\/\/)?)?[^\s:]+\.(db3?|sqlite3?)(\?.*)?$|^(file|sqlite):(?!\/\/\w+\.)/i
const MAIL_SERVICE = /(^|_)(resend|postmark|sendgrid|mailgun|brevo|sendinblue|mailersend|mailjet|mailchimp|mandrill|sparkpost|zepto(mail)?|plunk|loops|mailtrap|smtp2go|elastic_?email|usesend)(_|$)/i
const MAIL_SERVER = /^(mail|email|mailer|smtp|nodemailer)(_server|_smtp)?_(host|hostname|server|port|user|username|pass|password)$/i
/** Nobody answers there. */
const NOWHERE = "127.0.0.1:1"

/**
 * Other values for what the app's own settings would lead to: real databases, mail services and mail servers.
 * `given` is what the test sets itself, and stays. Whatever is written out in the start command wins over all of this.
 */
export function instead(own: Env, given: Env, { folder, services, mailPort }: { folder: string; services: string; mailPort: string }) {
  const out: Record<string, string> = {}
  const aws = Object.keys(own).some((name) => /^AWS_(ACCESS|SECRET|PROFILE|SES)/.test(name))
  if (aws) Object.assign(out, { AWS_ACCESS_KEY_ID: "pretend", AWS_SECRET_ACCESS_KEY: "pretend", AWS_SESSION_TOKEN: "", AWS_PROFILE: "", AWS_SHARED_CREDENTIALS_FILE: "/dev/null", AWS_CONFIG_FILE: "/dev/null" })
  for (const [name, value] of Object.entries(own)) {
    if (!value || name in given || name in out || name.startsWith("AUTHISM_")) continue
    const server = SERVER.exec(value)
    if (server) out[name] = /^postgres/i.test(value) && given.DATABASE_URL?.startsWith("postgres") ? given.DATABASE_URL : `${server[0]}${NOWHERE}/${/^redis/i.test(value) ? 0 : "throwaway"}`
    else if (HOSTED.test(value)) out[name] = `http://${NOWHERE}`
    else if (DATABASE_FILE.test(value)) out[name] = `${/^(file:|sqlite:(\/\/)?)/i.exec(value)?.[0] ?? ""}${join(folder, `${name}.db`)}`
    else if (/^smtps?:\/\//i.test(value)) out[name] = `smtp://127.0.0.1:${mailPort}`
    else if (MAIL_SERVICE.test(name) && /^https?:\/\//.test(value)) out[name] = `${services}/mail`
    else if ((MAIL_SERVICE.test(name) && /key|token|secret|pass/i.test(name)) || /^(re_|SG\.|xkeysib-|mlsn\.)\w/.test(value)) out[name] = `${/^(re_|SG\.|xkeysib-|mlsn\.|key-)/.exec(value)?.[0] ?? ""}pretend`
    else if (MAIL_SERVER.test(name)) out[name] = /host|server$/i.test(name) ? "127.0.0.1" : /port$/i.test(name) ? mailPort : ""
  }
  return out
}

/** Databases that the start command itself names, by the name of their setting. */
export const inCommand = (start: string) => [...start.matchAll(/(?:^|[\s;&(])([A-Za-z_]\w*)=(?:"([^"]*)"|'([^']*)'|(\S+))/g)]
  .filter(([, , ...values]) => { const value = values.find(Boolean) ?? ""; return !value.includes("$") && (HOSTED.test(value) || DATABASE_FILE.test(value) || (SERVER.test(value) && !/^redis/i.test(value))) })
  .map(([, name]) => name!)

const isSqlite = (file: string) => {
  try {
    const [head, at] = [Buffer.alloc(16), openSync(file, "r")]
    try { readSync(at, head, 0, 16, 0) } finally { closeSync(at) }
    return head.toString("latin1") === "SQLite format 3\0" || (head.every((one) => !one) && /\.(db3?|sqlite3?)$/i.test(file))
  } catch { return false }
}

const real = (path: string) => { try { return realpathSync(path) } catch { return path } }
const DATABASE_PORTS = [5432, 5433, 6543, 3306, 27017, 1433, 26257].map(String)

/** What the app and all it started have open: SQLite files, and lines to others. Undefined when this machine won't say. */
function opened(group: number): { files: string[]; lines: { to: string; port: string }[] } | undefined {
  const names = new Set<string>()
  try {
    const { stdout } = Bun.spawnSync(["lsof", "-w", "-n", "-P", "-g", String(group), "-Fn"], { stderr: "ignore", timeout: 10_000 })
    for (const line of stdout.toString().split("\n")) if (line.startsWith("n")) names.add(line.slice(1))
  } catch {} // No lsof here.
  if (!names.size && existsSync("/proc/self/fd"))
    for (const pid of readdirSync("/proc").filter((one) => /^\d+$/.test(one)))
      try {
        if (readFileSync(`/proc/${pid}/stat`, "latin1").replace(/^.*\) /s, "").split(" ")[2] !== String(group)) continue
        for (const fd of readdirSync(`/proc/${pid}/fd`)) names.add(readlinkSync(`/proc/${pid}/fd/${fd}`))
      } catch {} // Gone by now, or not ours to see.
  if (!names.size) return undefined
  const files = [...new Set([...names].filter((name) => name.startsWith("/")).map((name) => real(name.replace(/-(wal|shm|journal)$/, ""))))].filter(isSqlite)
  const lines = [...names].flatMap((name) => { const [, to, port] = /->(.+):(\d+)$/.exec(name) ?? []; return to && port ? [{ to, port }] : [] })
  return { files, lines }
}

/** Where in this SQLite file these words are: the names of the tables. */
function tablesWith(words: string, file: string) {
  try {
    const db = new Database(file, { readonly: true })
    try {
      const names = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name)
      return names.filter((name) => {
        const quoted = `"${name.replaceAll('"', '""')}"`
        const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${quoted})`).all()
        return columns.some((one) => db.query(`SELECT 1 FROM ${quoted} WHERE instr(lower(CAST("${one.name.replaceAll('"', '""')}" AS TEXT)), ?) LIMIT 1`).get(words))
      })
    } finally { db.close() }
  } catch { return [] }
}

const filesIn = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? filesIn(join(folder, one.name)) : [join(folder, one.name)]))

/** A started app, and the database it was given. */
export type Place = { group: number; folder: string; url: string; ask?: (query: string) => Promise<any[]> }

/** Whether this address is a row in the throwaway database. A log or another file that mentions it proves nothing. */
export async function holds({ folder, ask }: Place, email: string) {
  if (!ask) return filesIn(folder).some((file) => isSqlite(file) && tablesWith(email, file).length > 0)
  return (await tablesOn(ask, email)).length > 0
}

async function tablesOn(ask: NonNullable<Place["ask"]>, email: string) {
  const tables = await ask("SELECT quote_ident(table_schema) || '.' || quote_ident(table_name) AS name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')")
  const found: string[] = []
  for (const { name } of tables) if ((await ask(`SELECT 1 FROM ${name} AS one WHERE strpos(lower(one::text), '${email}') > 0 LIMIT 1`)).length) found.push(name.replace(/^public\./, ""))
  return found
}

/** What the app has open that isn't the throwaway database, and whether it has that one open. */
function elsewhere({ group, folder, url }: Place) {
  const open = opened(group)
  if (!open) return undefined
  const home = real(folder) + sep
  const our = url.startsWith("postgres") ? new URL(url).port || "5432" : ""
  const servers = new Set(open.lines.filter(({ port }) => port !== our && DATABASE_PORTS.includes(port)).map(({ to, port }) => `a database at ${to}:${port}`))
  const files = open.files.filter((file) => !file.startsWith(home))
  // Which database it is in on the server that we share, nobody can say from here. So that is no reason to stop yet.
  return { files, others: [...files, ...servers], ours: files.length < open.files.length || open.lines.some(({ port }) => port === our) }
}

/** The same server's other databases that somebody is in: does one of them have this address? Only reads. */
async function onServer({ url, ask }: Place, email: string) {
  if (!ask) return []
  const names = await ask("SELECT DISTINCT datname AS name FROM pg_stat_activity WHERE datname <> current_database()")
  const found = await Promise.all(names.map(async ({ name }) => {
    const address = new URL(url)
    address.pathname = `/${encodeURIComponent(name)}`
    const db = new SQL(address.toString(), { max: 1, connection: { default_transaction_read_only: "on", statement_timeout: "5000" } })
    const tables = await tablesOn(async (query) => db.unsafe(query), email).catch(() => [])
    await db.close()
    return tables.length ? [{ file: `the PostgreSQL database "${name}"`, tables }] : []
  }))
  return found.flat()
}

const HOW = `Point it at the throwaway one in "start": as a file in $THROWAWAY, or $DATABASE_URL. For example: "DB_FILE=$THROWAWAY/app.db bun server.ts"`
const LOST = `Does it keep everything in memory, or may its database be lost? Then say so: "throwaway": true`

/** Before the app even runs. */
export function refuseNamed({ start, throwaway }: Config) {
  const named = start && !throwaway ? inCommand(start) : []
  if (named.length) throw new Stop(`The start command gives the app a database of its own, in ${named.join(" and ")}, so nothing was started. ${HOW}\n${LOST}`)
}

/** Before anything is sent: does the app have another database open, and not ours? */
export function refuseOpen(place: Place) {
  const other = elsewhere(place)
  if (other && !other.ours && other.others.length)
    throw new Stop(`The app opened ${other.others.join(" and ")}, and not the throwaway database, so nothing was sent to it. ${HOW}\n${LOST}`)
}

/** Once somebody has signed up: the account must be in the throwaway database. If not, says where it may be. */
export async function prove(place: Place, email: string) {
  for (const end = Date.now() + 3000; ;) {
    if (await holds(place, email)) return
    if (Date.now() > end) break
    await Bun.sleep(100)
  }
  throw new Stop(`The app doesn't keep its accounts in the throwaway database, so the test stopped after one. ${await trace(place, email)}\n${HOW}\n${LOST}`)
}

/** Where the one account is, as far as this machine can tell. */
export async function trace(place: Place, email: string) {
  const other = elsewhere(place)
  const found = [...(other?.files ?? []).map((file) => ({ file, tables: tablesWith(email, file) })).filter(({ tables }) => tables.length), ...(await onServer(place, email))]
  if (found.length) return found.map(({ file, tables }) => `That one, ${email}, is now in ${file}, in ${tables.length > 1 ? "the tables" : "the table"} ${tables.join(", ")}. Remove it there, with whatever belongs to it, such as its session.`).join("\n")
  const places = other?.others ?? []
  return `If it was kept, it is in ${places.length ? places.join(" or ") : "whichever database the app uses"}: look for ${email}, and remove it with whatever belongs to it, such as its session.`
}
