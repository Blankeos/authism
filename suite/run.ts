// Runs the test files side by side: `bun run.ts [part of a file name …]`
import { Glob } from "bun"
import { attachSettings } from "./lib/harness"

const args = process.argv.slice(2)
if (args[0] === "settings") {
  for (const [name, value] of Object.entries(attachSettings())) console.log(`${name}=${JSON.stringify(value)}`)
  process.exit()
}

const files = [...new Glob("*.test.ts").scanSync(`${import.meta.dir}/tests`)]
  .filter((f) => !args.length || args.some((a) => f.includes(a)))
  .sort()
if (!files.length) throw new Error("No such test file")

// One server at a time can use the fixed ports of a running one.
const atOnce = process.env.AUTHISM_URL ? 1 : Number(process.env.AUTHISM_AT_ONCE ?? 4)
const queue = [...files]
let failed = 0
const totals = { pass: 0, fail: 0, skip: 0 }
const started = Date.now()

async function worker() {
  for (let file = queue.shift(); file; file = queue.shift()) {
    const run = Bun.spawn(["bun", "test", "--timeout", "30000", `./tests/${file}`], {
      cwd: import.meta.dir, stdout: "pipe", stderr: "pipe", env: process.env,
    })
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited])
    for (const key of ["pass", "fail", "skip"] as const)
      totals[key] += Number(new RegExp(`^\\s*(\\d+) ${key}$`, "m").exec(err)?.[1] ?? 0)
    if (code) failed++
    console.log(`${code ? "✗" : "✓"} ${file}`)
    if (code || process.env.AUTHISM_LIST) console.log((err + out).trimEnd())
  }
}
await Promise.all(Array.from({ length: atOnce }, worker))
console.log(`\n${totals.pass} passed, ${totals.fail} failed, ${totals.skip} skipped, in ${((Date.now() - started) / 1000).toFixed(1)} s`)
process.exit(failed ? 1 : 0)
