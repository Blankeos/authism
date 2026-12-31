// Everything under /auth. The spec (references/spec.md) says what each part must do.
import { Hono } from "hono"
import { db, now } from "./db"
import { type Env, answerError, readBody, report, sameSiteOnly } from "./http"
import { isOn } from "./providers"
import { accountRoutes } from "./routes-account"
import { emailRoutes } from "./routes-email"
import { providerRoutes } from "./routes-providers"
import { tokenRoutes } from "./routes-token"
import { mailIsOn, mustConfirm } from "./settings"

export { type Env, answerError, sameSiteOnly } from "./http"
export { currentUser, needUser, needFreshUser } from "./sessions"

export const auth = new Hono<Env>()

auth.use(async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
})
auth.use(sameSiteOnly)
auth.use(readBody)
auth.onError(answerError)

auth.get("/methods", (c) => c.json({ confirm_email: mustConfirm, mail: mailIsOn, google: isOn("google"), github: isOn("github") }))
auth.route("/", emailRoutes)
auth.route("/", accountRoutes)
auth.route("/", tokenRoutes)
auth.route("/", providerRoutes)
auth.all("/*", (c) => c.json({ error: { code: "not_found", message: "There is nothing here." } }, 404))

if (!mustConfirm) console.log("auth: email confirmation is off (AUTH_CONFIRM_EMAIL=off)")

// Expiry is checked on every read; this only keeps the tables small.
async function cleanUp() {
  const time = now()
  for (const table of ["auth_session", "auth_token", "auth_flow"] as const)
    await db.deleteFrom(table).where("expires_at", "<=", time).execute()
  await db.deleteFrom("auth_limit").where("resets_at", "<=", time).execute()
}
const cleanUpQuietly = () => cleanUp().catch((error) => report("cleaning up failed", error))
void cleanUpQuietly()
setInterval(cleanUpQuietly, 3600_000).unref()
