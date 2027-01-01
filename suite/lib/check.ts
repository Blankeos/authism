// `test` and `describe` as Bun has them, which also write down what happened and what could not be checked.
import * as bun from "bun:test"
import { appendFileSync } from "node:fs"
import { basename } from "node:path"
import { AUTHISM, NotChecked, Stop } from "./config"
import { last, stopAll } from "./harness"

// Bun's test runner ends without an "exit". A test that failed halfway may have left a server.
bun.afterAll(stopAll)

export { expect } from "bun:test"
export { NotChecked } from "./config"

export type Result = {
  file: string; name: string; result: "passed" | "failed" | "not checked"
  /** Why it failed, or why it was not checked. */
  why?: string
  stranger?: string; page?: string; look?: string
}
/** What a stranger could do if this fails, the page that says what is right, and what to look at in the code. */
type About = { stranger?: string; page?: string; look?: string }
type Work = (...args: any[]) => unknown

const OUT = process.env.AUTHISM_RESULTS
export const LIMIT = Number(process.env.AUTHISM_TIMEOUT ?? 60_000)
const inside: string[] = []

function write(name: string, result: Result["result"], why?: string, about: About = {}) {
  if (OUT) appendFileSync(OUT, `${JSON.stringify({ file: basename(Bun.main).replace(/\.test\.ts$/, ""), name, result, why, ...(result === "failed" && about) } satisfies Result)}\n`)
}

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").trim()
const named = (name: string) => [...inside, name].join(": ")

function one(name: string, work: Work, about: About = {}, args: unknown[] = []) {
  const full = named(args.length ? name.replace("%s", String(args[0])) : name)
  bun.test(args.length ? name.replace("%s", String(args[0])) : name, async () => {
    let timer: Timer | undefined
    last.sign = Date.now()
    const late = new Promise((_, no) => { timer = setInterval(() => Date.now() - last.sign > LIMIT && no(new Error(`No answer for ${LIMIT / 1000} seconds`)), 500) })
    try {
      await Promise.race([work(...args), late])
      write(full, "passed")
    } catch (error) {
      const why = plain((error as Error).message ?? String(error))
      const can = !(error instanceof NotChecked || (!AUTHISM && error instanceof Stop))
      write(full, can ? "failed" : "not checked", why, about)
      if (can) throw error
    } finally {
      clearInterval(timer)
    }
  }, 20 * LIMIT)
}

function skipped(why: string) {
  const skip = (name: string) => {
    write(named(name), "not checked", why)
    bun.test.skip(name, () => {})
  }
  return Object.assign(skip, { each: (list: readonly unknown[]) => (name: string) => { for (const item of list) skip(name.replace("%s", String(item))) } })
}

const why = () => (process.env.AUTHISM_URL ? "needs to start the app itself" : "only PostgreSQL can be in this state")
const each = (list: readonly unknown[]) => (name: string, work: Work) => { for (const item of list) one(name, work, {}, [item].flat()) }

export const test = Object.assign((name: string, work: Work) => one(name, work), {
  each,
  skipIf: (off: boolean) => (off ? skipped(why()) : Object.assign((name: string, work: Work) => one(name, work), { each })),
})
/** A test that says what it means when it fails. */
export const check = (name: string, about: Required<About>, work: Work) => one(name, work, about)

function group(name: string, work: Work, args: unknown[] = []) {
  const full = args.length ? name.replace("%s", String(args[0])) : name
  bun.describe(full, async () => {
    inside.push(full)
    try {
      await work(...args)
    } finally {
      inside.pop()
    }
  })
}
const groups = (list: readonly unknown[]) => (name: string, work: Work) => { for (const item of list) group(name, work, [item]) }
export const describe = Object.assign((name: string, work: Work) => group(name, work), {
  skipIf: (off: boolean, reason?: string) => {
    if (!off) return Object.assign((name: string, work: Work) => group(name, work), { each: groups })
    const skip = (name: string) => write(named(name), "not checked", reason ?? why())
    return Object.assign(skip, { each: (list: readonly unknown[]) => (name: string) => { for (const item of list) skip(name.replace("%s", String(item))) } })
  },
})
