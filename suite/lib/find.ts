// Looks at a running app for `authism init`: asks for likely paths, signs nobody up, and says what it couldn't tell.
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { type Config, Stop } from "./config"
import { open } from "./harness"
import { ALL, providerSettings } from "./providers"

const LIKELY: Record<string, string[]> = {
  "/sign-in": ["/sign-in", "/signin", "/login", "/log-in", "/sessions", "/session"],
  "/sign-up": ["/sign-up", "/signup", "/register", "/join", "/users"],
  "/sign-out": ["/sign-out", "/signout", "/logout", "/log-out", "/leave"],
  "/reset-password": ["/reset-password", "/forgot-password", "/forgot", "/password/forgot", "/password-reset"],
  "/reset-password/finish": ["/reset-password/finish", "/reset-password/confirm", "/reset", "/forgot-password/verify", "/password/reset", "/password-reset/confirm"],
  "/sign-in/code": ["/sign-in/code", "/login/code", "/login/otp", "/otp", "/otp/send"],
  "/sign-in/code/finish": ["/sign-in/code/finish", "/login/code/verify", "/login/otp/verify", "/otp/verify"],
  "/password": ["/password", "/change-password", "/password/change"],
}
const PEOPLE = ["/", "/me", "/user", "/session", "/current-user", "/whoami"]
const PARENTS = ["/auth", "/api/auth", "/api", "/api/v1/auth", "/v1/auth", "/api/v1", "/v1", "/users", "/api/users", ""]
/** Every key at once, to see which providers the app knows. */
const { AUTH_TEST_PROVIDERS, ...keys } = providerSettings("", ALL)
/** Whether the app has keys for this one: set here, in its start command, or in a .env of its folder. Only whether, never which. */
function hasKeys(id: string) {
  const name = `${id}_client_id`.toUpperCase()
  const folder = process.env.AUTHISM_DIR ?? process.cwd()
  const files = readdirSync(folder).filter((file) => /^\.env(\.(local|development|production))*$/.test(file)).map((file) => readFileSync(join(folder, file), "utf8").replace(/^\s*#.*$/gm, ""))
  return Boolean(process.env[name]) || [process.env.AUTHISM_CMD ?? "", ...files].some((text) => new RegExp(`(^|\\s)${name}[ \\t]*=[ \\t]*(?!""|'')[^\\s#]`, "m").test(text))
}
const say = (what: object) => new Promise<void>((done) => process.stdout.write(`authism:${JSON.stringify(what)}\n`, () => done()))

try {
  // Any answer will do here. An app made from Authism may need its tables to start. Another may trip over them, and gets none.
  const app = await open(keys, true, ["1-sign-in", "2-organizations"]).catch((error: Error) => {
    if (!error.message.startsWith("The app stopped by itself")) throw error
    return open(keys, true).catch(() => { throw error })
  })
  try {
    /** One at a time, as an app may count us. When it has had enough, it starts anew. */
    const ask = async (method: string, path: string, again = true): Promise<{ status: number; text: string; type: string; to: string | null }> => {
      const res = await fetch(app.base + (path || "/"), { method, redirect: "manual", headers: method === "POST" ? { "content-type": "application/json", origin: app.origin } : {}, body: method === "POST" ? "{}" : undefined })
      if (res.status === 429) {
        if (!again || !process.env.AUTHISM_CMD) throw new Stop(`${method} ${path} answered 429: too many requests. Wait, or let this command start the app: ${process.env.AUTHISM_NAME ?? "authism"} init --start "<command>"`)
        await app.restart({}, true)
        return ask(method, path, false)
      }
      return { status: res.status, text: await res.text(), type: res.headers.get("content-type") ?? "", to: res.headers.get("location") }
    }
    const notes: string[] = []
    let found: Config = { authism: false }
    const inTurn = async <T, R>(list: T[], work: (one: T) => Promise<R>) => {
      const out: R[] = []
      for (const one of list) out.push(await work(one))
      return out
    }
    const ours = (await inTurn(PARENTS, async (parent) => ({ parent, ...(await ask("GET", `${parent}/methods`)) }))).find(({ status, text }) => status === 200 && text.includes(`"confirm_email"`))
    if (ours) {
      const { providers, organizations } = JSON.parse(ours.text)
      const known: string[] = providers.map((one: { id: string }) => one.id)
      // The whole list is nobody's choice. A shorter one is, with or without keys.
      const whole = known.length === Object.keys(ALL).length
      const ids = whole ? known.filter(hasKeys) : known
      found = { ...(ours.parent !== "/auth" && { path: ours.parent }), ...(ids.length && { providers: ids }), ...(organizations && { organizations }) }
      notes.push(`This is Authism, at ${ours.parent}.`, whole ? `It still has the whole list of ${known.length} providers. Written down: ${ids.join(", ") || "none"}. The others have no keys here, so they are left out.`
        : ids.length ? `Its providers: ${ids.join(", ")}. Take out those the app doesn't really use.` : "It has no providers.")
      const gone = ({ status, text }: { status: number; text: string }) => status === 404 && !text.includes("method_off")
      const routes: NonNullable<Config["routes"]> = {}
      for (const route of Object.keys(LIKELY).filter((one) => !one.endsWith("/finish") && one !== "/sign-in/code")) {
        if (!gone(await ask("POST", ours.parent + route))) continue
        const [place, ...more] = (await inTurn(LIKELY[route]!, async (path) => (gone(await ask("POST", ours.parent + path)) ? "" : path))).filter(Boolean)
        if (place && !more.length) routes[route] = place
        notes.push(place ? `  ${route}: ${more.length ? `could be ${[place, ...more].join(" or ")}. Choose one, and add it to "routes"` : place}` : `  ${route}: not found. Add it to "routes", or false if the app doesn't have it`)
      }
      if (Object.keys(routes).length) found.routes = routes
      notes.push(organizations ? "It has organizations." : "Organizations are off.")
    } else {
      // What it says to a path that can't be there, so that we know one that is.
      const nothing = { POST: await ask("POST", "/no-such-path-7f3a"), GET: await ask("GET", "/no-such-path-7f3a") }
      const there = (method: "GET" | "POST", { status, text }: { status: number; text: string }) => ![404, 405, 501].includes(status) && !(status === nothing[method].status && text === nothing[method].text)
      const hits = await inTurn(PARENTS, async (parent) => {
        const routes: Record<string, string[]> = {}
        for (const [route, paths] of Object.entries(LIKELY)) {
          const good = (await inTurn(paths, async (path) => (there("POST", await ask("POST", parent + path)) ? path : ""))).filter(Boolean)
          if (good.length) routes[route] = good
          // Nobody signs in here, so nothing else is here either.
          if (route === "/sign-in" && !good.length) break
        }
        return { parent, routes }
      })
      const best = hits.sort((a, b) => Object.keys(b.routes).length - Object.keys(a.routes).length)[0]!
      if (!best.routes["/sign-in"]) throw new Stop("Found no sign-in here: no usual path answers a POST. Write authism.json by hand: https://authism.pages.dev/testing")
      const routes: NonNullable<Config["routes"]> = {}
      notes.push(`This isn't Authism. Its paths are under ${best.parent || "/"}. Each of these answered an empty request:`)
      const people = (await inTurn(PEOPLE, async (path) => {
        const answer = await ask("GET", path === "/" ? best.parent : best.parent + path)
        return there("GET", answer) && /json/.test(answer.type) ? path : ""
      })).filter(Boolean)
      for (const [route, paths] of [["/", people] as const, ...Object.entries(LIKELY).map(([route]) => [route, best.routes[route] ?? []] as const)]) {
        if (!paths.length) notes.push(`  ${route}: not found${["/", "/sign-in", "/sign-up", "/sign-out"].includes(route) ? `. The test needs it: add it to "routes"` : ", so it is left out"}`)
        else if (paths.length > 1) notes.push(`  ${route}: could be ${paths.join(" or ")}. Choose one, and add it to "routes"`)
        else {
          notes.push(`  ${route}: ${paths[0]}`)
          if (paths[0] !== route || !["/", "/sign-in", "/sign-up", "/sign-out"].includes(route)) routes[route] = paths[0]!
        }
      }
      // A way in through a provider answers by sending people there.
      const signIn = typeof routes["/sign-in"] === "string" ? routes["/sign-in"] : "/sign-in"
      const known = await inTurn(["google", "github", "discord", "apple", "microsoft", "facebook"].flatMap((id) => [`${signIn}/`, "/", "/oauth/", "/with/"].map((before) => ({ id, before }))), async ({ id, before }) => {
        const { status, to } = await ask("GET", `${best.parent}${before}${id}`)
        return status >= 300 && status < 400 && to?.startsWith("https://") ? { id, before } : undefined
      })
      const ways = known.filter((one) => one !== undefined)
      if (ways.length) {
        found.providers = [...new Set(ways.map(({ id }) => id))]
        // A moved sign-in takes them along.
        if (ways[0]!.before !== `${signIn}/` || signIn === "/sign-in") routes["/sign-in/:provider"] = `${ways[0]!.before}:provider`
        notes.push(`  providers: ${found.providers.join(", ")}, at ${ways[0]!.before}…`, `  /sign-in/:provider/callback: taken to be ${ways[0]!.before}…/callback. If it isn't, add it to "routes"`)
      }
      found = { ...found, path: best.parent || "/", routes }
      notes.push(`Not looked at: the names of its fields (taken to be "email" and "password"), and where a mail server and a database are set.`)
    }
    await say({ found, notes })
  } finally {
    if (process.env.AUTHISM_CMD) await app.stop()
  }
} catch (error) {
  await say({ stop: error instanceof Stop ? error.message : `The look went wrong: ${(error as Error).message}` })
}
process.exit()
