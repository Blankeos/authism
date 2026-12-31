// Runs the test for chosen providers on copies of this server with none and with two of them.
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const here = import.meta.dir
const all = JSON.parse(readFileSync(join(here, "../data/providers.json"), "utf8"))
let failed = 0
for (const names of [[], ["google", "github"]]) {
  const copy = mkdtempSync(join(tmpdir(), "authism-chosen-"))
  cpSync(join(here, "src"), join(copy, "javascript/src"), { recursive: true, dereference: true })
  symlinkSync(resolve(here, "node_modules"), join(copy, "javascript/node_modules"))
  symlinkSync(resolve(here, "../demo"), join(copy, "demo"))
  const list = join(copy, "javascript/src/auth/providers.json")
  writeFileSync(list, JSON.stringify(Object.fromEntries(names.map((name) => [name, all[name]]))))
  const run = Bun.spawnSync(["bun", "run.ts", "chosen"], {
    cwd: join(here, "../suite"), stdout: "inherit", stderr: "inherit",
    env: { ...process.env, AUTHISM_CMD: "bun src/server.ts", AUTHISM_DIR: join(copy, "javascript"), AUTHISM_PROVIDERS: list },
  })
  console.log(`${run.exitCode ? "✗" : "✓"} with ${names.join(" and ") || "no provider"}`)
  if (run.exitCode) failed++
  rmSync(copy, { recursive: true })
}
process.exit(failed ? 1 : 0)
