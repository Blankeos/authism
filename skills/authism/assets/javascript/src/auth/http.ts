// What every request passes before anything else, and what every answer looks like.
import { setTimeout as sleep } from "node:timers/promises"
import type { Context, MiddlewareHandler } from "hono"
import { isIP } from "node:net"
import { settings } from "./settings"

/** `address` is the connection's own, handed over by the server. */
export type Env = { Bindings: { address?: string }; Variables: { body?: Record<string, unknown> } }
export type Ctx = Context<Env>

/** Throw one anywhere; the person gets its code and message. */
export class Refusal extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429,
    public code: string,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message)
  }
}

export function answerError(error: Error, c: Ctx) {
  if (error instanceof Refusal)
    return c.json({ error: { code: error.code, message: error.message } }, error.status, error.headers)
  report("a request failed", error)
  return c.json({ error: { code: "internal", message: "Something went wrong. Try again." } }, 500)
}

// On Node, a log that nobody reads any more would otherwise end the server with the next line.
for (const log of [process.stdout, process.stderr]) log.on("error", () => {})

/** Only the kind and message: never a body, a query's values or a header. */
export function report(what: string, error: unknown) {
  console.error(`auth: ${what}: ${error instanceof Error ? `${error.name}: ${error.message}` : "unknown"}`)
}

const going = new Set<Promise<unknown>>()

/** Work that happens after the answer, so nobody can time it. */
export function afterAnswering(what: string, work: () => Promise<unknown>) {
  const done = sleep(0).then(work).catch((error) => report(what, error)).finally(() => going.delete(done))
  going.add(done)
}

/** Waits for the mails that are on their way, 10 seconds at most. Call it before the process ends. */
export async function finish() {
  const late = sleep(10_000)
  while (going.size && (await Promise.race([Promise.all(going).then(() => true), late.then(() => false)])));
}

/** For what comes after a change is saved: trouble with it is logged, because the change itself worked. */
export const quietly = (what: string, work: Promise<unknown>) => work.catch((error) => report(what, error))

/** What follows `Bearer` in the Authorization header. Undefined without one: other kinds are not for us. */
export const bearerOf = (c: Ctx) => /^bearer(| .*)$/i.exec(c.req.header("authorization") ?? "")?.[1]?.trim()

/**
 * A phone app: it holds the token itself, and says so. Its cookies are never read and it gets none. No page
 * can pass for one: `sameSiteOnly` refuses whatever has a browser's headers, which a script can't take away.
 */
export const isApp = (c: Ctx) => bearerOf(c) !== undefined || c.req.header("auth-client") === "app"

/** Refuses changes that another site asks for, and pages that pass for an app. Put it on your own endpoints too. */
export const sameSiteOnly: MiddlewareHandler<Env> = async (c, next) => {
  if (isApp(c)) {
    if (c.req.header("origin") !== undefined || c.req.header("sec-fetch-site") !== undefined) throw crossSite()
  } else if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin")
    const site = c.req.header("sec-fetch-site")
    if ((origin !== undefined && origin !== settings.url) || (site !== undefined && site !== "same-origin" && site !== "none"))
      throw crossSite()
  }
  await next()
}
const crossSite = () => new Refusal(403, "cross_site", "This request came from another site.")

const LARGEST_BODY = 16 * 1024

/** The body's named strings. A name ending in ? may be left out, and is null then. */
export function readFields<const N extends string>(c: Ctx, ...names: N[]) {
  const body = bodyOf(c)
  const fields: Record<string, string | null> = {}
  for (const asked of names) {
    const name = asked.replace("?", "")
    const value = body[name] ?? null
    if (value === null ? !asked.endsWith("?") : typeof value !== "string" || value.includes("\0")) throw badRequest()
    fields[name] = value as string | null
  }
  return fields as { [K in N as K extends `${infer Name}?` ? Name : K]: K extends `${string}?` ? string | null : string }
}

export const tooLarge = () => new Refusal(413, "too_large", "This request is too large.")
export const badRequest = () => new Refusal(400, "invalid_request", "This request is not in the right form.")

/** What `readBody` found; nothing sent counts as no fields. */
export const bodyOf = (c: Ctx) => c.get("body") ?? {}

/** Every request with a body passes this, also where no field is asked for. */
export const readBody: MiddlewareHandler<Env> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") c.set("body", await readJson(c))
  await next()
}

async function readJson(c: Ctx): Promise<Record<string, unknown>> {
  const stream = c.req.raw.body
  if (!stream) return {}
  const type = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase()
  if (type !== "application/json") throw new Refusal(415, "not_json", "Send JSON.")
  const bytes = await readSoon(stream)
  if (!bytes) throw tooLarge()
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch {
    throw badRequest()
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw badRequest()
  return value as Record<string, unknown>
}

/** A small body that takes longer than 10 seconds is somebody holding the line. */
export async function readSoon(stream: ReadableStream<Uint8Array>) {
  let timer: Timer | undefined
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(badRequest()), 10_000)))
  try {
    return await Promise.race([readAtMost(stream, LARGEST_BODY), late])
  } finally {
    clearTimeout(timer)
  }
}

/** Everything in the stream, or null as soon as it is more than `most`, whatever it said about its size. */
export async function readAtMost(stream: ReadableStream<Uint8Array>, most: number): Promise<Uint8Array | null> {
  const pieces: Uint8Array[] = []
  let size = 0
  for await (const piece of stream) {
    size += piece.byteLength
    if (size > most) return null
    pieces.push(piece)
  }
  return Buffer.concat(pieces)
}

/** Who is asking: the connection's address, or what your own proxies say, counted from the right. */
export function addressOf(c: Ctx): string {
  const own = plainAddress(c.env.address) ?? "unknown"
  if (settings.trustedProxies === 0) return own
  const forwarded = (c.req.header("x-forwarded-for") ?? "").split(",")
  return plainAddress(forwarded.at(-settings.trustedProxies)?.trim()) ?? own
}

/** The address in one spelling, with IPv4 written as IPv6 turned back into IPv4. */
function plainAddress(address: string | undefined): string | null {
  if (!address) return null
  if (isIP(address) === 4) return address
  const [bare = ""] = address.split("%")
  if (isIP(bare) !== 6) return null
  const short = new URL(`http://[${bare}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(short)
  if (!mapped) return short
  const [high, low] = [parseInt(mapped[1]!, 16), parseInt(mapped[2]!, 16)]
  return [high >> 8, high & 255, low >> 8, low & 255].join(".")
}

/** One home or server usually holds a whole /64 of IPv6, so it counts as one. */
export function networkOf(address: string): string {
  if (!address.includes(":")) return address
  const [left = "", right] = address.split("::")
  const start = left ? left.split(":") : []
  const end = right ? right.split(":") : []
  const groups = right === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill("0"), ...end]
  return `${groups.slice(0, 4).join(":")}::/64`
}
