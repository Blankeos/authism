// The `authism` command. `authism test` checks an app, `authism init` writes its first authism.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { type Config, FILE, Stop, check, nearest, read, wants } from "./lib/config"
import type { Result } from "./lib/check"
import { type Ran, count, files, run } from "./run"

type Release = { version: string; date: string; security_fixes: number; changes: string[] }
const RELEASES: Release[] = JSON.parse(readFileSync(join(import.meta.dir, "../releases.json"), "utf8"))
const VERSION = RELEASES[0]!.version
/** For an app that was made before versions had numbers. */
const BEFORE = "0.0.0"
const NEWEST = process.env.AUTHISM_RELEASES ?? "https://raw.githubusercontent.com/Blankeos/authism/main/releases.json"
const SITE = "https://authism.pages.dev"
const OWNER = "--i-own-it-and-its-data-can-go"

/** How this command was typed. */
const ME = process.env.AUTHISM_NAME ?? "authism"
const HELP = `authism ${VERSION}

  authism test            start this app with an empty database, attack its sign-in, and say what happened
  authism test <address>  the same for an app that runs already, on this machine
  authism init            look at the app, and write a first ${FILE}
  authism env             the settings for an app that you start yourself

  --start "<command>"     how to start the app. Default: "start" in ${FILE}, then the start script in package.json
  --database <address>    a PostgreSQL server where databases may be made and dropped. Default: SQLite
  --throwaway             the app's database may be filled with made-up accounts, or lost
  --json                  the result for programs
  ${OWNER}
                          allow an address that isn't this machine

Exit code: 0 when nothing failed, 1 when something did, 2 when it could not test.
${SITE}/testing`

/** What a failure in each file means, where the tests don't say it one by one. */
const MEANS: Record<string, [stranger: string, page: string]> = {
  account: ["keep or take over an account while its password or email changes", "/spec/endpoints"],
  apps: ["get at the session of a phone app", "/spec/apps"],
  chosen: ["use a provider you didn't choose", "/provider-list"],
  codes: ["guess or reuse a mailed code", "/spec/codes"],
  limits: ["guess passwords or flood inboxes without being stopped", "/spec/limits"],
  linking: ["get into an account through a provider", "/spec/providers"],
  organizations: ["do more in an organization than their role allows", "/spec/organizations"],
  providers: ["come in through a provider as someone else", "/spec/providers"],
  requests: ["make someone's browser act for them, or crash the app with an odd request", "/spec/requests"],
  reset: ["use or outlive a password reset", "/spec/endpoints"],
  sessions: ["use a session that should have ended", "/spec/sessions"],
  settings: ["profit from a dangerous setting that nobody noticed", "/spec/settings"],
  "sign-in": ["learn who has an account, or keep an old session", "/spec/endpoints"],
  "sign-up": ["take an address that isn't theirs, or read secrets in the database", "/spec/passwords"],
  token: ["use a token where it should open nothing", "/tokens"],
  trouble: ["find accounts half made, or people locked out, after a hiccup", "/spec/races"],
  unconfirmed: ["hold on to an account made with someone else's address", "/spec/unconfirmed"],
}

/** Written by hand, as there are nine of them. */
function options(argv: string[]) {
  const given: Record<string, string | boolean> = {}
  const rest: string[] = []
  const texts = ["--start", "--database"]
  const all = [...texts, "--throwaway", "--json", "--help", "--version", OWNER]
  for (let i = 0; i < argv.length; i++) {
    const [name = "", value] = argv[i]!.startsWith("--") ? argv[i]!.split(/=(.*)/s) : [argv[i]!]
    if (!name.startsWith("-")) rest.push(name)
    else if (name === "-h") given["--help"] = true
    else if (!all.includes(name)) throw new Stop(`There is no ${name}. ${nearest(name, all)}`)
    else if (texts.includes(name)) {
      const text = value ?? argv[++i]
      if (!text) throw new Stop(`${name} needs a value`)
      given[name] = text
    } else given[name] = true
  }
  return { given, rest }
}

/** Files of an app in another language. A package.json beside one of these may be only its frontend. */
const OTHERS = ["go.mod", "Cargo.toml", "package.blood", "pyproject.toml", "requirements.txt", "Gemfile", "composer.json", "mix.exs", "pom.xml", "build.gradle", "build.gradle.kts"]

const isLocal = (host: string) => /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(host)

/** The config, what was said on the command line, and what the folder gives away. */
function prepare(command: "test" | "init", folder: string, given: Record<string, string | boolean>, address?: string) {
  const found = read(folder)
  const config: Config = { ...found }
  if (address) {
    config.url = /^[a-z]+:\/\//i.test(address) ? address : `http://${address}`
    delete config.start
  }
  if (given["--start"]) {
    if (address) throw new Stop("Give an address or --start, not both")
    config.start = given["--start"] as string
    delete config.url
  }
  if (given["--database"]) config.database = given["--database"] as string
  if (given["--throwaway"]) config.throwaway = true
  let from = found?.start && config.start === found.start ? FILE : "the command line"
  if (!config.url && !config.start) {
    const file = join(folder, "package.json")
    const script = existsSync(file) && JSON.parse(readFileSync(file, "utf8")).scripts?.start
    const other = OTHERS.find((name) => existsSync(join(folder, name)))
    if (!script || other) throw new Stop(`How does this app start? ${script ? `There is a ${other} here, and the start script in package.json, \`${script}\`, may be only its frontend. ` : ""}Say: ${ME} ${command} --start "<command>"\nOr start it yourself, and give its address: ${ME} ${command} http://localhost:3000`)
    config.start = script
    from = "package.json"
  }
  if (config.url) {
    if (!URL.canParse(config.url)) throw new Stop(`${config.url} is not an address`)
    const { hostname } = new URL(config.url)
    if (!isLocal(hostname) && !given[OWNER]) throw new Stop(`${hostname} is not this machine. These tests attack: they make accounts, send mails, guess passwords and fill up limits, so real people may be locked out.\nOnly for an app that is yours, with data that may be lost. If you mean it, add ${OWNER}`)
    if (!config.throwaway) throw new Stop(`This fills the app's database with made-up accounts, and uses up its limits. Start the app with a database that may be lost, then add --throwaway.\nEasier: let the test start the app, with a database of its own: ${ME} ${command} --start "<command>"`)
  }
  if (config.database && !/^(sqlite|postgres(ql)?:\/\/.+)$/.test(config.database)) throw new Stop(`The database must be "sqlite", or the address of a PostgreSQL server`)
  if (config.database?.startsWith("postgres")) {
    const { hostname } = new URL(config.database)
    if (!isLocal(hostname) && !given[OWNER]) throw new Stop(`The database server at ${hostname} is not this machine. The tests make and drop databases there. If you mean it, add ${OWNER}`)
  }
  return { config, found: Boolean(found), from }
}

const starting = (config: Config, from: string) => `Starting the app with \`${config.start}\`, from ${from}`

const settingsFor = (config: Config, folder: string, more: string[] = []) => ({
  ...process.env,
  AUTHISM_CONFIG: JSON.stringify(config),
  AUTHISM_DIR: folder,
  AUTHISM_CMD: config.start,
  AUTHISM_URL: config.url,
  AUTHISM_DATABASE: config.database ?? "sqlite",
  AUTHISM_ORGANIZATIONS: config.organizations ? "on" : undefined,
  AUTHISM_PROVIDERS: (config.providers ?? []).join(","),
  AUTHISM_MORE: more.length ? more.join(",") : undefined,
  // An app that isn't Authism starts anew for each check, and may take its time.
  AUTHISM_TIMEOUT: config.authism === false ? "240000" : undefined,
  // The app's programs, as a package script finds them.
  // `bunx --bun` puts a "node" that is Bun first. A real one wins, as it does when the app runs.
  PATH: [join(folder, "node_modules/.bin"), ...(process.env.PATH ?? "").split(":").sort((a, b) => Number(/\/bun-node-/.test(a)) - Number(/\/bun-node-/.test(b)))].join(":"),
})

/** One look at the app, in a process of its own, before any test: does it start, is the database ours, can we sign up? */
async function look(config: Config, folder: string) {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "lib/look.ts")], { env: settingsFor(config, folder), stdout: "pipe", stderr: "pipe" })
  const stop = () => child.kill("SIGTERM")
  process.on("exit", stop)
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  process.off("exit", stop)
  const answer = /^authism:(.*)$/m.exec(out)?.[1]
  if (!answer) throw new Stop(err.trim() || "The app could not be looked at")
  const said = JSON.parse(answer) as { stop?: string; providers?: string[]; cookie?: string; old?: boolean }
  if (said.stop) throw new Stop(said.stop)
  return said
}

const older = (a: string, b: string) => {
  const [x, y] = [a, b].map((one) => one.split(".").map(Number)) as [number[], number[]]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]!
  return false
}

/** How far the app's recipe is behind. Not knowing is fine, and is said. */
async function news(version: string) {
  const list = await fetch(NEWEST, { signal: AbortSignal.timeout(3000) }).then((res) => (res.ok ? (res.json() as Promise<Release[]>) : undefined)).catch(() => undefined)
  if (!Array.isArray(list) || !list[0]?.version) return { known: false as const, says: "Could not find out whether there is a newer recipe." }
  const newer = list.filter((one) => older(version, one.version))
  if (!newer.length) return { known: true as const, releases_behind: 0, security_fixes_behind: 0 }
  const fixes = newer.reduce((sum, one) => sum + one.security_fixes, 0)
  return {
    known: true as const, newest: list[0].version, releases_behind: newer.length, security_fixes_behind: fixes, read: `${SITE}/changes`,
    says: `A newer recipe is out: ${list[0].version}. This app was made ${version === BEFORE ? "before versions had numbers" : `from ${version}`}, ${newer.length} release${newer.length > 1 ? "s" : ""} and ${fixes} security fix${fixes === 1 ? "" : "es"} behind. What changed: ${SITE}/changes`,
  }
}

/** The same words each time: no invented addresses, ports or ids in them. */
const steady = (text: string) => text.replace(/\b([a-z]+)\.[a-z0-9]{4,}@example\.com/gi, "$1@example.com").replace(/(localhost|127\.0\.0\.1):\d+/g, "$1").replace(/authism-[A-Za-z0-9]{6}\b/g, "authism-…").replace(/\b(?=[\w-]*\d)[\w-]{24,}\b/g, "…")
const indent = (text: string, by: string) => text.split("\n").map((line, i) => (i ? by + line : line)).join("\n")

async function test(argv: string[]) {
  const { given, rest } = options(argv)
  const folder = process.cwd()
  const { config, found, from } = prepare("test", folder, given, rest[0])
  const json = Boolean(given["--json"])
  const say = (text = "") => { if (!json) console.log(text) }
  const ours = config.authism !== false
  const mine = config.providers ?? []
  say(`${config.url ? `Testing ${config.url}` : starting(config, from)}, on ${config.database && config.database !== "sqlite" ? "PostgreSQL" : config.url ? "its own database" : "SQLite"}`)

  const started = Date.now()
  const { providers = [], cookie, old } = await look(config, folder)
  if (cookie) config.cookie = cookie
  const more = providers.filter((id) => !mine.includes(id))
  const names = ours ? files().filter((file) => (file !== "organizations" || config.organizations) && (file !== "apps" || config.app_url)) : ["everywhere"]
  const all: Result[] = []
  let broken = false
  await run(names, settingsFor(config, folder, more), config.url ? 1 : Number(process.env.AUTHISM_AT_ONCE ?? 4), ({ ok, results }: Ran) => {
    all.push(...results)
    if (!ok) broken = true
    if (!json && process.stdout.isTTY) process.stdout.write(".")
  })
  if (process.stdout.isTTY) say()
  const order = files()
  all.sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file))

  const failures = all.filter((one) => one.result === "failed").map(({ file, name, why = "", stranger, page, look }) => {
    const [does, its] = MEANS[file] ?? ["", "/spec"]
    return { test: name, stranger_could: stranger ?? does, look_at: `${SITE}${page ?? its}`, in_the_code: look, seen: steady(why), file: `suite/tests/${file}.test.ts` }
  })
  // A test of a provider the app never chose is nothing the app lacks.
  const [others, unchecked] = [true, false].map((yes) => all.filter((one) => one.result === "not checked" && /^needs (a |.*which this app doesn't have)|^the app has no providers/.test(one.why ?? "") === yes)) as [Result[], Result[]]
  const skipped = [...Map.groupBy(unchecked, (one) => steady(one.why ?? ""))].map(([why, some]) => ({ what: some.map((one) => one.name), why }))
  const parts = [
    ...(more.length ? [{ what: more.map((id) => `signing in with ${id}`), why: `its code is there, but it isn't among the "providers" in ${FILE}. Fine if nobody uses it` }] : []),
    ...(ours && !config.organizations ? [{ what: ["organizations"], why: `off. Set "organizations": true if the app has them` }] : []),
    ...(ours && !config.app_url ? [{ what: ["phone apps"], why: `no "app_url" in ${FILE}` }] : []),
    ...(ours ? [] : [{ what: ["Authism's exact answers and tables"], why: `this app says it isn't Authism` }, { what: ["organizations", "phone apps", "other ways in, such as magic links or passkeys"], why: "the tests don't know how this app does them" }]),
    ...(!ours && mine.length && !wants("redirect_url", "/sign-in/:provider", config) ? [{ what: ["being sent to another site after signing in"], why: `if the app takes an address to go to, name its field: "fields": { "redirect_url": "…" }` }] : []),
    { what: ["https"], why: "everything ran over http, so nobody looked at whether the real site marks its cookie Secure" },
  ]
  const { passed, failed } = count(all)
  const totals = { passed, failed, not_checked: skipped.length + parts.length }
  const version = config.version ?? (old ? BEFORE : null)
  const differs = ours && version && version !== VERSION
    ? version === BEFORE ? `This app was made before versions had numbers, and these are the tests of ${VERSION}. A failure may be something that changed since: ${SITE}/changes`
    : older(version, VERSION)
      ? `This app was made from ${version}, and these are the tests of ${VERSION}. A failure may be something that changed in between: ${SITE}/changes. For the tests of ${version}, use the command of that version.`
      : `This app was made from ${version}, and these tests are older: ${VERSION}. Use the command of ${version}.`
    : null
  const behind = ours ? await news(version ?? VERSION) : null
  // Without a failure, a file that isn't "ok" is one that could not be run to its end.
  const nothing = !totals.failed && (!totals.passed || broken)
  const code = totals.failed ? 1 : nothing ? 2 : 0

  if (json) {
    console.log(JSON.stringify({
      result: totals.failed ? "failed" : nothing ? "not tested" : "nothing failed", counts: totals, app: config.url ?? config.start, authism: ours,
      tests_version: VERSION, app_version: version, version_note: differs, providers_checked: mine, tests_for_other_providers: others.length, failures, not_checked: [...parts, ...skipped], recipe: behind,
    }, null, 2))
    return code
  }
  say(`\n${totals.passed} passed, ${totals.failed} failed, ${totals.not_checked} not checked. ${Math.round((Date.now() - started) / 1000)} seconds, tests of ${VERSION}.`)
  say(mine.length ? `Providers checked: ${mine.join(", ")}.` : more.length ? "No providers checked." : "This app has no providers, so none were checked.")
  if (failures.length) say(`\nFAILED`)
  for (const one of failures) say(`\n✗ ${one.test}\n    A stranger could: ${one.stranger_could}\n    Look at: ${one.look_at}${one.in_the_code ? `\n    In the code: ${one.in_the_code}` : ""}\n    Seen: ${indent(one.seen, "      ")}`)
  say(`\nNOT CHECKED`)
  for (const { what, why } of parts) say(`- ${what.length > 6 ? `${what.slice(0, 3).join(", ")} and ${what.length - 3} more` : what.join(", ")}: ${why}`)
  for (const { what, why } of skipped) say(`- ${what.length > 4 ? `${what.length} tests` : what.map((one) => `"${one}"`).join(", ")}: ${why}`)
  say(`\nThis says which checks passed, not that the app is safe. What no test here can see: ${SITE}/not-covered`)
  if (ours && !version) say(`${found ? `${FILE} has no "version"` : `There is no ${FILE}`}, so the app was taken to be made from ${VERSION}. \`${ME} init\` writes it down.`)
  if (differs) say(`\n! ${differs}`)
  if (behind?.says) say(`\n${behind.known ? "! " : ""}${behind.says}`)
  return code
}

async function init(argv: string[]) {
  const { given, rest } = options(argv)
  const folder = process.cwd()
  if (existsSync(join(folder, FILE))) throw new Stop(`There is a ${FILE} already. Change it by hand, or move it away first`)
  const { config, from } = prepare("init", folder, given, rest[0])
  console.log(config.url ? `Looking at ${config.url}` : starting(config, from))
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "lib/find.ts")], { env: settingsFor({ ...config, authism: false }, folder), stdout: "pipe", stderr: "pipe" })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  const answer = /^authism:(.*)$/m.exec(out)?.[1]
  if (!answer) throw new Stop(err.trim() || "The app could not be looked at")
  const { stop, notes, found, old } = JSON.parse(answer) as { stop?: string; notes: string[]; found: Config; old?: boolean }
  if (stop) throw new Stop(stop)
  const written: Config = { ...(found.authism === false ? {} : { version: old ? BEFORE : VERSION }), ...(from === "package.json" || !config.start ? {} : { start: config.start }), ...found }
  if (old) notes.push(`It was made before versions had numbers, so "version" is ${BEFORE}: security fixes are missing. Bring it up to date: ${SITE}/changes`)
  check(written)
  writeFileSync(join(folder, FILE), `${JSON.stringify(written, null, 2)}\n`)
  console.log(`\n${notes.join("\n")}\n\nWrote ${FILE}:\n${JSON.stringify(written, null, 2)}\n\nRead it, correct what is wrong, then run: ${ME} test`)
  return 0
}

/** For an app that runs already: what it must be started with, so that its mail and providers are the pretend ones. */
async function env() {
  const folder = process.cwd()
  return Bun.spawn([process.execPath, join(import.meta.dir, "lib/env.ts")], { env: settingsFor(read(folder) ?? {}, folder), stdout: "inherit", stderr: "inherit" }).exited
}

try {
  const [command, ...rest] = process.argv.slice(2)
  if (command === "test" && !rest.includes("--help") && !rest.includes("-h")) process.exitCode = await test(rest)
  else if (command === "init" && !rest.includes("--help") && !rest.includes("-h")) process.exitCode = await init(rest)
  else if (command === "env") process.exitCode = await env()
  else if (command === "--version") console.log(VERSION)
  else if (!command || command === "help" || command === "-h" || command.startsWith("--") || ["test", "init"].includes(command)) console.log(HELP)
  else throw new Stop(`There is no command "${command}". ${nearest(command, ["test", "init", "env"])}`)
} catch (error) {
  if (!(error instanceof Stop)) throw error
  if (process.argv.includes("--json")) console.log(JSON.stringify({ result: "not tested", why: error.message }, null, 2))
  else console.error(`Not tested. ${error.message}`)
  process.exitCode = 2
}
process.exit()
