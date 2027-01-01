// Is an app's real database left alone, and its mail service? Runs the command on copies of the sample app that are set up wrong.
// bun untouched.ts
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const sample = join(import.meta.dir, "sample")
const code = readFileSync(join(sample, "server.ts"), "utf8")
const usual = JSON.parse(readFileSync(join(sample, "authism.json"), "utf8"))
const all = mkdtempSync(join(tmpdir(), "authism-untouched-"))
let bad = 0

type Case = {
  name: string
  /** Changes to the sample's code, for the real database and the real mail service of this case. */
  code?: (real: string, service: string) => [from: string, to: string][]
  env?: (real: string, service: string) => string
  start?: string
  command?: "test" | "init"
  /** How it ends, words that it says, and the most that may be in the real places. */
  exit: number; says?: string; people?: number; mails?: number
}

const TABLES = code.match(/^db\.run\(`CREATE.*$/gm)!.join("\n")
const DB = `const db = new Database(process.env.DB_FILE ?? ":memory:")`
const JOIN = `"POST /api/join": async (req, { mail, pass }) => {\n`
const SERVICE = `"https://api.resend.com/emails"`
/** Opens the real one only when somebody signs up, and writes the address into a log in the throwaway folder. */
const late = (real: string): [string, string][] => [
  [DB, `let db = new Database(":memory:")\nlet open = false`],
  [JOIN, `${JOIN}if (!open) { open = true; db = new Database(${JSON.stringify(real)}); ${TABLES} }\nrequire("node:fs").appendFileSync(process.env.THROWAWAY + "/app.log", mail + "\\n")\n`],
]
const fixed = (real: string): [string, string][] => [[DB, `const db = new Database(${JSON.stringify(real)})`]]

const CASES: Case[] = [
  { name: "the database is set in .env", env: (real) => `DB_FILE=${real}`, start: "bun server.ts", exit: 0 },
  { name: "init, and the database is set in .env", env: (real) => `DB_FILE=${real}`, command: "init", start: "bun server.ts", exit: 0 },
  { name: "the database is set in the start command", start: "DB_FILE=./real.db bun server.ts", exit: 2, says: "in DB_FILE, so nothing was started" },
  { name: "the database is fixed in the code", code: fixed, exit: 2, says: "so nothing was sent to it" },
  { name: "init, and the database is fixed in the code", code: fixed, command: "init", exit: 2, says: "so nothing was sent to it" },
  { name: "the database is opened late, with only a log in the throwaway folder", code: late, exit: 2, says: "real.db, in the table people. Remove it there", people: 1 },
  { name: "init, and the database is opened late", code: late, command: "init", exit: 2, says: "real.db, in the table people. Remove it there", people: 1 },
  { name: "the mail service and its key are in .env", code: () => [[SERVICE, "process.env.RESEND_BASE_URL + \"/emails\""]], env: (_, service) => `RESEND_BASE_URL=${service}\nRESEND_API_KEY=re_real`, exit: 0 },
  { name: "the mail service is fixed in the code", code: (_, service) => [[SERVICE, JSON.stringify(`${service}/emails`)]], exit: 2, says: "no mail came to the pretend mail server", mails: 1 },
]

await Promise.all(CASES.map(async (one, i) => {
  const [folder, real] = [join(all, String(i)), join(all, String(i), "real.db")]
  mkdirSync(folder)
  let mails = 0
  const service = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ id: ++mails }) })
  const address = `http://127.0.0.1:${service.port}`
  const changed = (one.code?.(real, address) ?? []).reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`The sample has no ${from}`)
    return text.replace(from, () => to)
  }, code)
  // The paths that `init` looks for.
  writeFileSync(join(folder, "server.ts"), one.command === "init" ? changed.replace("/api/join", "/api/register").replace("{ mail, pass }) => {\n", "{ email: mail, password: pass }) => {\n") : changed)
  if (one.env) writeFileSync(join(folder, ".env"), one.env(real, address))
  const start = one.start ?? usual.start
  if (one.command !== "init") writeFileSync(join(folder, "authism.json"), JSON.stringify({ ...usual, start }))
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), ...(one.command === "init" ? ["init", "--start", start] : ["test"])], { cwd: folder, stdout: "pipe", stderr: "pipe" })
  const [out, err, exit] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited])
  service.stop(true)
  let people = 0
  try { people = new Database(real, { readonly: true }).query<{ n: number }, []>("SELECT count(*) AS n FROM people").get()!.n } catch {} // There is none.
  const right = exit === one.exit && (out + err).includes(one.says ?? "") && people === (one.people ?? 0) && mails === (one.mails ?? 0)
  if (!right) bad++
  console.log(`${right ? "fine  " : "WRONG "}  ${one.name}: ended with ${exit}, ${people} in the real database, ${mails} real mails${right ? "" : `\n${out.slice(0, 1500)}${err}`}`)
}))
rmSync(all, { recursive: true, force: true })
process.exit(bad ? 1 : 0)
