#!/usr/bin/env node
// Runs the command with Bun: the one you have, or else a copy that npx fetches.
import { spawn, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("cli.ts", import.meta.url))
const [major = 0, minor = 0] = (spawnSync("bun", ["--version"], { encoding: "utf8" }).stdout ?? "").split(".").map(Number)
const [command, ...first] = major > 1 || (major === 1 && minor >= 3) ? ["bun"] : ["npx", "-y", "bun@1"]
const fromNpm = () => "version" in JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const name = () => (fromNpm() ? "authism" : "github:Blankeos/authism")
// What its messages tell you to type: the way you typed it.
const AUTHISM_NAME = /[\\/]_npx[\\/]/.test(cli) ? `npx ${name()}` : /[\\/]\.?bunx-/.test(cli) ? `${process.versions.bun ? "bunx --bun" : "bunx"} ${name()}` : `node ${process.argv[1]}`
const child = spawn(command, [...first, cli, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, AUTHISM_NAME } })
// Ctrl+C reaches both: the child stops the app first.
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal))
child.on("error", () => {
  console.error("This needs Bun: https://bun.sh")
  process.exit(2)
})
child.on("exit", (code) => process.exit(code ?? 2))
