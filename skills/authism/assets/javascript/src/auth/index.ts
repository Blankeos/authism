// Everything under /auth. The spec (references/spec.md) says what each part must do.
import { Hono } from "hono"
import { db, now } from "./db"
import { type Env, answerError, readBody, report, sameSiteOnly } from "./http"
import { accountRoutes } from "./routes-account"
import { emailRoutes } from "./routes-email"
import { organizationRoutes } from "./routes-organizations"
import { formCallback, providerRoutes } from "./routes-providers"
import { tokenRoutes } from "./routes-token"
import { clients, mailIsOn, mustConfirm, settings } from "./settings"

export { type Env, answerError, finish, sameSiteOnly } from "./http"
export { needMember } from "./organizations"
export { currentUser, needUser, needFreshUser } from "./sessions"

export const auth = new Hono<Env>()

auth.use(async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
})
auth.route("/", formCallback)
auth.use(sameSiteOnly)
auth.use(readBody)
auth.onError(answerError)

auth.get("/methods", (c) => c.json({ confirm_email: mustConfirm, mail: mailIsOn, code: settings.codeKey !== null, organizations: settings.organizations, providers: [...clients].map(([id, { name }]) => ({ id, name })) }))
auth.route("/", emailRoutes)
auth.route("/", accountRoutes)
auth.route("/", tokenRoutes)
auth.route("/", organizationRoutes)
auth.route("/", providerRoutes)
auth.all("/*", (c) => c.json({ error: { code: "not_found", message: "There is nothing here." } }, 404))

if (!mustConfirm) console.log("auth: email confirmation is off (AUTH_CONFIRM_EMAIL=off)")

// Expiry is checked on every read; this only keeps the tables small.
async function cleanUp() {
  const time = now()
  for (const table of ["auth_session", "auth_token", "auth_flow", ...(settings.organizations ? ["auth_invitation" as const] : [])] as const)
    await db.deleteFrom(table).where("expires_at", "<=", time).execute()
  await db.deleteFrom("auth_limit").where("resets_at", "<=", time).execute()
}
const cleanUpQuietly = () => cleanUp().catch((error) => report("cleaning up failed", error))
void cleanUpQuietly()
setInterval(cleanUpQuietly, 3600_000).unref()
