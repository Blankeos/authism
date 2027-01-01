// Do the checks in everywhere.test.ts notice? Runs them on the sample app: safe, then with one hole at a time.
// bun holes.ts [part of a hole's name]
import { availableParallelism } from "node:os"
import { join } from "node:path"

/** The hole, and a piece of the name of the check that must find it. */
const HOLES: Record<string, string> = {
  sql: "only the right password", tells: "never tells who", quick: "nor does the time", endless: "password guesses come", burst: "same moment",
  forwarded: "invented address", keeps: "always makes a new session", stays: "signing out ends", number: "can't be made up", script: "no script or other site",
  form: "another site signs", cors: "no other site may read", row: "holds a password", short: "three letters", retake: "signing up again",
  twice: "a reset link works once", "lost stays": "a reset link works once", "lost hands": "a reset link works once", six: "a reset link can't be guessed",
  "lost tells": "asking for a reset", "lost waits": "asking for a reset", host: "never comes from the request", "change stays": "puts the other browsers out",
  "digits twice": "a mailed code works once", "digits endless": "guesses at a code", state: "only the browser that set off", anywhere: "never leaves the app",
  doubt: "doesn't vouch for", squatter: "Google: whoever took an address first", "digits squatter": "a mailed code: whoever took",
  // Alone, one is harmless: the cookie travels, and nothing stops the request.
  "everywhere,form": "no script or other site",
}
/** What an honest app may do that once confused a test: a habit of the sample app, a hole beside it, and the check that must still find it. */
const HABITS: [habit: string, hole: string, check: string][] = [
  ["greets", "twice", "a reset link works once"], ["greets", "host", "never comes from the request"], ["greets late", "lost stays", "a reset link works once"],
  ["crowded", "forwarded", "invented address"], ["ticks", "tells", "never tells who"], ["ticks", "stays", "signing out ends"], ["ticks,locks", "burst", "same moment"],
]
const only = process.argv[2]
const chosen = Object.entries(HOLES).filter(([hole]) => !only || hole.includes(only))
type Said = { counts: { passed: number; failed: number }; failures: { test: string; seen: string }[]; not_checked: { what: string[]; why: string }[] }

async function ask(holes: string, habits = ""): Promise<Said> {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "test", "--json"], { cwd: join(import.meta.dir, "sample"), env: { ...process.env, HOLES: holes, HABITS: habits }, stdout: "pipe", stderr: "inherit" })
  return JSON.parse(await new Response(run.stdout).text())
}

let bad = 0
/** With no hole in it, every check must pass. */
async function fine(habit: string) {
  const safe = await ask("", habit)
  if (!safe.counts) throw new Error(JSON.stringify(safe))
  const { passed, failed } = safe.counts
  const wrong = failed || passed < 27
  if (wrong) bad++
  console.log(`${wrong ? "WRONG " : "fine  "}  the safe app${habit && `, which ${habit.replace("crowded", "is crowded")}`}: ${passed} passed, ${failed} failed${safe.failures.map((one) => `\n        ${one.test}: ${one.seen}`).join("")}`)
}
await fine("")
const queue: [hole: string, check: string, habit?: string][] = [...chosen, ...HABITS.filter(([habit, hole]) => !only || `${habit} ${hole}`.includes(only)).map(([habit, hole, check]) => [hole, check, habit] as [string, string, string])]
if (!only) {
  await Promise.all(["greets", "greets late", "crowded", "ticks,locks"].map(fine))
  // Guesses without an end, in an app that soon refuses everything: nobody can tell, and the result says why.
  await Promise.all([["digits endless", "guesses at a code"], ["endless", "password guesses"]].map(async ([hole = "", check = ""]) => {
    const why = (await ask(hole, "crowded")).not_checked.find(({ what }) => what.some((one) => one.includes(check)))?.why ?? ""
    const says = why.includes("refuses every request") && why.includes("still worked")
    if (!says) bad++
    console.log(`${says ? "fine  " : "WRONG "}  ${hole}, crowded: ${why || "not said to be unchecked"}`)
  }))
}
await Promise.all(Array.from({ length: Math.max(2, Math.floor(availableParallelism() / 2)) }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [hole, check, habit = ""] = next
    const { failures = [] } = await ask(hole, habit)
    const found = failures.some((one) => one.test.includes(check))
    if (!found) bad++
    console.log(`${found ? "found " : "MISSED"}  ${hole}${habit && `, ${habit}`}  ←  ${failures.map((one) => one.test).join(" | ") || "nothing failed"}`)
  }
}))
process.exit(bad ? 1 : 0)
