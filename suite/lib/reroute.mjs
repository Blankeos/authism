// Loaded into an app that isn't Authism, when it runs on Node or Bun. Calls to well-known providers and mail services
// go to the pretend ones instead. Everything else is left alone.
import { readFileSync } from "node:fs"
import http from "node:http"
import https from "node:https"
import { syncBuiltinESMExports } from "node:module"

const to = process.env.AUTHISM_REROUTE
const providers = new Set(["openidconnect.googleapis.com", "www.googleapis.com"])
for (const [, host] of readFileSync(new URL("../../data/providers.json", import.meta.url), "utf8").matchAll(/"https:\/\/([a-z0-9.-]+)/g)) providers.add(host)
const mail = /^(api\.(eu\.)?(resend|postmarkapp|sendgrid|zeptomail|mailgun|brevo|mailersend|mailjet|sparkpost|useplunk)\.(com|net|in|eu)|email\.[a-z0-9-]+\.amazonaws\.com)$/

/** Where this address is played, if it is. */
const played = (url) => {
  if (!to || url.protocol !== "https:") return undefined
  if (mail.test(url.hostname)) return new URL(`${to}/mail`)
  return providers.has(url.hostname) ? new URL(`${to}/${url.hostname}${url.pathname}${url.search}`) : undefined
}

const { fetch } = globalThis
globalThis.fetch = Object.assign(async (input, init) => {
  const request = input instanceof Request ? input : undefined
  const url = played(new URL(request?.url ?? input, "http://localhost"))
  if (!url) return fetch(input, init)
  if (!request) return fetch(url, init)
  const body = ["GET", "HEAD"].includes(request.method) ? undefined : await request.arrayBuffer()
  return fetch(url, { method: request.method, headers: request.headers, body, ...init })
}, fetch)

const { request } = https
https.request = (...args) => {
  const done = args.find((one) => typeof one === "function")
  const [first, second] = args
  const options = { ...(typeof first === "object" && !(first instanceof URL) ? first : {}), ...(typeof second === "object" ? second : {}) }
  const url = typeof first === "string" || first instanceof URL ? new URL(first) : new URL(`https://${options.hostname ?? options.host}${options.path ?? "/"}`)
  const there = played(url)
  if (!there) return request(...args)
  const headers = Object.fromEntries(Object.entries(options.headers ?? {}).filter(([name]) => name.toLowerCase() !== "host"))
  return http.request(there, { method: options.method, headers }, done)
}
https.get = (...args) => {
  const asked = https.request(...args)
  asked.end()
  return asked
}
syncBuiltinESMExports()
