// authism.json: what differs from Authism as it is. Everything in it may be left out.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

type Fields = Record<string, unknown>
export type Config = {
  version?: string
  authism?: boolean
  start?: string
  url?: string
  database?: string
  throwaway?: boolean
  path?: string
  routes?: Record<string, string | boolean>
  fields?: Fields
  form?: boolean
  cookie?: string
  providers?: string[]
  organizations?: boolean
  app_url?: string
}
export const FILE = "authism.json"
export const LIST = join(import.meta.dir, "../../data/providers.json")

const KINDS: Record<keyof Config, string> = {
  version: "text", authism: "true or false", start: "text", url: "text", database: "text", throwaway: "true or false",
  path: "text", routes: "an object", fields: "an object", form: "true or false", cookie: "text", providers: "a list", organizations: "true or false", app_url: "text",
}
/** Every path under /auth, as references/endpoints.md has them. */
export const ROUTES = [
  "/", "/methods", "/sign-up", "/sign-up/finish", "/sign-in", "/sign-in/code", "/sign-in/code/finish", "/sign-in/token",
  "/sign-in/:provider", "/sign-in/:provider/callback", "/sign-out", "/reset-password", "/reset-password/finish", "/link",
  "/sessions", "/sessions/:id", "/password", "/email", "/email/finish", "/user", "/providers/:provider", "/providers/:provider/finish",
  "/token", "/keys", "/organizations", "/organizations/:id", "/invitation", "/invitation/finish",
]
/** Every field that a test sends. */
export const FIELDS = ["email", "password", "current_password", "name", "redirect_url", "token", "code", "code_verifier", "code_challenge", "code_challenge_method", "role"]
/** Any sign-in has these. */
const ALWAYS = ["/", "/sign-up", "/sign-in", "/sign-out"]

/** The person has to change something before anything can be tested. */
export class Stop extends Error {}
/** This one can't be checked here, and why. */
export class NotChecked extends Error {}

export function read(folder: string, file = FILE): Config | undefined {
  const path = join(folder, file)
  if (!existsSync(path)) return undefined
  let json: unknown
  try {
    json = JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    throw new Stop(`${file} is not JSON: ${(error as Error).message}`)
  }
  return check(json, file)
}

export function check(json: any, file = FILE): Config {
  const no = (what: string): never => { throw new Stop(`${file}: ${what}`) }
  if (typeof json !== "object" || json === null || Array.isArray(json)) no("must be an object")
  const known = (key: string, all: string[], what: string) => all.includes(key) || no(`"${key}" is not ${what}. ${nearest(key, all)}`)
  for (const [key, value] of Object.entries(json)) {
    known(key, Object.keys(KINDS), "a key")
    const kind = KINDS[key as keyof Config]
    const is = Array.isArray(value) ? "a list" : { string: "text", boolean: "true or false", object: "an object" }[typeof value as string]
    if (is !== kind || value === null) no(`"${key}" must be ${kind}`)
  }
  const config = json as Config
  if (config.start && config.url) no(`"start" and "url" don't go together: "start" lets the test start the app, "url" is for one that runs already`)
  if (config.path !== undefined && !config.path.startsWith("/")) no(`"path" must start with /, such as "/api/auth"`)
  if (config.version !== undefined && !/^\d+\.\d+\.\d+$/.test(config.version)) no(`"version" must look like "0.1.0"`)
  if (config.app_url && !/^[a-z][a-z0-9+.-]*:\/./i.test(config.app_url)) no(`"app_url" must be an address, such as "https://phone.example.com/signed-in"`)
  for (const [route, to] of Object.entries(config.routes ?? {})) {
    known(route, ROUTES, "a route")
    if (typeof to !== "boolean" && !/^([A-Z]+ )?\/\S*$/.test(to as string)) no(`routes "${route}" must be a path such as "/login" or "PUT /login", or true or false`)
    const missing = typeof to === "string" && /:[a-z]+/.exec(route)?.[0]
    if (missing && !(to as string).includes(missing)) no(`routes "${route}" must have ${missing} in its new path too`)
  }
  // Text gives a field another name. Anything else is a value of the app's own.
  const names = (list: Fields) => { for (const [name, to] of Object.entries(list)) if (typeof to === "string" || Array.isArray(to)) known(name, FIELDS, "a field") }
  for (const [name, to] of Object.entries(config.fields ?? {})) {
    if (!name.startsWith("/")) { names({ [name]: to }); continue }
    known(name, ROUTES, "a route")
    if (typeof to !== "object" || to === null || Array.isArray(to)) no(`fields "${name}" must be an object`)
    names(to as Fields)
  }
  const providers = Object.keys(JSON.parse(readFileSync(LIST, "utf8")))
  for (const id of config.providers ?? []) known(id, providers, "a provider")
  return config
}

/** "Did you mean …?", or all there are. */
export function nearest(key: string, all: string[]) {
  const [best, far] = all.map((one) => [one, distance(key.toLowerCase(), one)] as const).sort((a, b) => a[1] - b[1])[0]!
  return far <= Math.max(2, best.length / 2.5) ? `Did you mean "${best}"?` : `There are: ${all.join(", ")}`
}

function distance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]!
}

/** What the command found out, for the test files, which run on their own. */
export const config: Config = JSON.parse(process.env.AUTHISM_CONFIG ?? "{}")
/** False for a sign-in that somebody else made. */
export const AUTHISM = config.authism !== false

/** Which of our routes this path is, and where it lives in the app. A line takes everything under it along. */
function find(path: string, { routes = {}, authism }: Config) {
  const parts = path.split("/").slice(1)
  const fits = (route: string) => {
    const ours = route.split("/").slice(1)
    return ours.length === parts.length && ours.every((part, i) => part === parts[i] || (part.startsWith(":") && parts[i]))
  }
  const route = ROUTES.find(fits) ?? path
  const ours = route.split("/").slice(1)
  const line = Object.keys(routes)
    .filter((key) => key === route || (key !== "/" && routes[key] !== true && route.startsWith(`${key}/`)))
    .sort((a, b) => b.length - a.length)[0]
  const to = line === undefined ? undefined : routes[line]
  const missing = to === false || (authism === false && to === undefined && !ALWAYS.includes(route))
  if (missing) return { route }
  if (typeof to !== "string") return { route, to: path }
  const [, method, target = ""] = /^(?:([A-Z]+) )?(.*)$/.exec(to)!
  const filled = target.replace(/:[a-z]+/g, (name) => parts[ours.indexOf(name)] ?? name)
  const rest = line === route ? [] : parts.slice(line!.split("/").length - 1)
  return { route, method: line === route ? method : undefined, to: [filled.replace(/\/$/, ""), ...rest].join("/") || "/" }
}

/** Whether the app says it has this one. */
export const has = (route: string, from = config) => find(route, from).to !== undefined

/** One of our requests, as this app wants it. Whole addresses, such as a callback, are the app's own already. */
export function translate(method: string, path: string, json?: unknown, from = config) {
  if (!/^\/auth(?=[/?#]|$)/.test(path)) return { method, path, json }
  const [, name = "", query = ""] = /^\/auth([^?#]*)(.*)$/.exec(path)!
  const { route, to, method: other } = find(name || "/", from)
  if (to === undefined) throw new NotChecked(`the app has no ${route}`)
  const parent = (from.path ?? "/auth").replace(/\/$/, "")
  return {
    method: other && method !== "GET" ? other : method,
    path: (parent + (to === "/" ? "" : to) || "/") + rename(query, route, from),
    json: json !== null && typeof json === "object" && !Array.isArray(json) ? fields(json as Fields, route, from) : json,
  }
}

const namesFor = (route: string, { fields = {} }: Config) =>
  ({ ...Object.fromEntries(Object.entries(fields).filter(([name]) => !name.startsWith("/"))), ...(fields[route] as Fields) })

function fields(json: Fields, route: string, from: Config) {
  const names = namesFor(route, from)
  const out: Fields = {}
  for (const [name, value] of Object.entries(json)) {
    const to = names[name]
    for (const one of typeof to === "string" ? [to] : Array.isArray(to) ? to : [name]) out[one as string] = value
  }
  // Whatever isn't a name is sent as it is: `"terms": true`.
  for (const [name, value] of Object.entries(names)) if (!(name in json) && typeof value !== "string" && !Array.isArray(value)) out[name] = value
  return out
}

function rename(query: string, route: string, from: Config) {
  const names = namesFor(route, from)
  return query.replace(/([?&])([a-z_]+)=/g, (whole, sign, name) => (typeof names[name] === "string" ? `${sign}${names[name]}=` : whole))
}

/** Whether the app asked for a field that Authism would leave out. */
export const wants = (name: string, route: string, from = config) => name in namesFor(route, from)
