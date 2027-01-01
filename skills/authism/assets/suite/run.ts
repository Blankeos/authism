// Runs the test files side by side: `bun run.ts [part of a file name …]`
import { Glob } from "bun"
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Result } from "./lib/check"

// Told to stop, it takes everything it started along.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130))

export type Ran = { file: string; ok: boolean; results: Result[]; output: string }

export const files = (only: string[] = []) => [...new Glob("*.test.ts").scanSync(`${import.meta.dir}/tests`)]
  .map((file) => file.replace(/\.test\.ts$/, ""))
  .filter((file) => !only.length || only.some((part) => file.includes(part)))
  .sort()

export async function run(names: string[], env: Record<string, string | undefined>, atOnce: number, done: (ran: Ran) => void) {
  const queue = [...names]
  const folder = mkdtempSync(join(tmpdir(), "authism-results-"))
  const children = new Set<Bun.Subprocess>()
  const end = () => children.forEach((child) => child.kill("SIGTERM"))
  process.on("exit", end)
  /** Files that Bun itself crashed on once. They get a second try, and a crash is never the app's fault. */
  const crashed = new Set<string>()
  const worker = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const out = join(folder, file)
      const child = Bun.spawn([process.execPath, "test", "--timeout", env.AUTHISM_TIMEOUT ?? "60000", `./tests/${file}.test.ts`], {
        cwd: import.meta.dir, stdout: "pipe", stderr: "pipe", env: { ...env, AUTHISM_RESULTS: out },
      })
      children.add(child)
      const [text, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      children.delete(child)
      const results: Result[] = existsSync(out) ? readFileSync(out, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []
      if (code && !results.some((one) => one.result === "failed") && /Bun has crashed|^panic(\(.*\))?: /m.test(err)) {
        if (!crashed.has(file)) {
          crashed.add(file)
          queue.push(file)
          rmSync(out, { force: true })
          continue
        }
        results.push({ file, name: `the rest of ${file}`, result: "not checked", why: "Bun, which runs the tests, crashed twice. Run the command again" })
        done({ file, ok: false, results, output: (err + text).trimEnd() })
        continue
      }
      // Trouble outside a test: it didn't start, or printed a secret.
      if (code && !results.some((one) => one.result === "failed"))
        results.push({ file, name: `${file}: starting, stopping, or what it prints`, result: "failed", why: /^error: (.+(?:\n(?!\s+at ).+){0,12})/m.exec(err.replace(/\x1b\[[0-9;]*m/g, ""))?.[1] ?? err.slice(-1500) })
      done({ file, ok: code === 0, results, output: (err + text).trimEnd() })
    }
  }
  await Promise.all(Array.from({ length: atOnce }, worker))
  process.off("exit", end)
  rmSync(folder, { recursive: true, force: true })
}

export const count = (results: Result[]) => ({
  passed: results.filter((one) => one.result === "passed").length,
  failed: results.filter((one) => one.result === "failed").length,
  not_checked: results.filter((one) => one.result === "not checked").length,
})

if (import.meta.main) {
  const names = files(process.argv.slice(2))
  if (!names.length) throw new Error("No such test file")
  const all: Result[] = []
  let broken = false
  const started = Date.now()
  await run(names, process.env, Number(process.env.AUTHISM_AT_ONCE ?? 4), ({ file, ok, results, output }) => {
    all.push(...results)
    if (!ok) broken = true
    console.log(`${ok ? "✓" : "✗"} ${file}`)
    if (!ok || process.env.AUTHISM_LIST) console.log(output)
  })
  const { passed, failed, not_checked } = count(all)
  console.log(`\n${passed} passed, ${failed} failed, ${not_checked} not checked, in ${((Date.now() - started) / 1000).toFixed(1)} s`)
  for (const [why, some] of Map.groupBy(all.filter((one) => one.result === "not checked"), (one) => one.why)) console.log(`  not checked: ${some.length}, ${why}`)
  process.exit(failed ? 1 : broken ? 2 : 0)
}
