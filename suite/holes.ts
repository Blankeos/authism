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
const only = process.argv[2]
const chosen = Object.entries(HOLES).filter(([hole]) => !only || hole.includes(only))
type Said = { counts: { passed: number; failed: number }; failures: { test: string; seen: string }[] }

async function ask(holes: string): Promise<Said> {
  const run = Bun.spawn([process.execPath, join(import.meta.dir, "cli.ts"), "test", "--json"], { cwd: join(import.meta.dir, "sample"), env: { ...process.env, HOLES: holes }, stdout: "pipe", stderr: "inherit" })
  return JSON.parse(await new Response(run.stdout).text())
}

const safe = await ask("")
if (!safe.counts) throw new Error(JSON.stringify(safe))
const { passed, failed } = safe.counts
let bad = failed || passed < 27 ? 1 : 0
console.log(`${bad ? "WRONG " : "fine  "}  the safe app: ${passed} passed, ${failed} failed${safe.failures.map((one) => `\n        ${one.test}: ${one.seen}`).join("")}`)
const queue = [...chosen]
await Promise.all(Array.from({ length: Math.max(2, Math.floor(availableParallelism() / 2)) }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [hole, check] = next
    const { failures = [] } = await ask(hole)
    const found = failures.some((one) => one.test.includes(check))
    if (!found) bad++
    console.log(`${found ? "found " : "MISSED"}  ${hole}  ←  ${failures.map((one) => one.test).join(" | ") || "nothing failed"}`)
  }
}))
process.exit(bad ? 1 : 0)
