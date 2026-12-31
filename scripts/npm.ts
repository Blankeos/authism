// Makes the package for npm in dist/npm, with the version from releases.json.
// bun scripts/npm.ts && npm publish dist/npm
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const to = join(root, "dist/npm")
const { private: _, ...about } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const [{ version }] = JSON.parse(readFileSync(join(root, "releases.json"), "utf8"))
rmSync(to, { recursive: true, force: true })
mkdirSync(to, { recursive: true })
for (const name of about.files.filter((one: string) => !one.startsWith("!")))
  cpSync(join(root, name), join(to, name), { recursive: true, filter: (path) => !path.includes("node_modules") })
writeFileSync(join(to, "package.json"), `${JSON.stringify({ ...about, version }, null, 2)}\n`)
console.log(`authism ${version} is in dist/npm`)
