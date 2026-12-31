// Going to Google or GitHub, coming back, and deciding whose account that is.
import { Hono } from "hono"
import { type Tables, type Tx, db, now } from "./db"
import { type Ctx, type Env, Refusal, addressOf, badRequest, networkOf, readJson, report } from "./http"
import { countStart } from "./limits"
import { mailNotice } from "./mail"
import { type Person, type ProviderName, authorizeUrl, isOn, whoIs } from "./providers"
import { hashSecret, newId, newSecret } from "./secrets"
import { type NewSession, clearFlow, currentUser, holdUser, makeSession, needFreshUser, readFlow, sendFlow, signIn } from "./sessions"
import { settings } from "./settings"

export const providerRoutes = new Hono<Env>()

const TEN_MINUTES = 600

/** Ends a visit with one of the fixed codes the sign-in page knows. */
class Failed extends Error {
  constructor(public code: "sign_in_cancelled" | "sign_in_expired" | "sign_in_failed" | "email_not_verified" | "account_exists" | "already_linked") {
    super(code)
  }
}

const providers = ["google", "github"]

providerRoutes.post("/:provider/start", async (c, next) => {
  const name = c.req.param("provider")
  if (!providers.includes(name)) return next()
  if (!isOn(name)) throw new Refusal(404, "method_off", "That way of signing in is not set up here.")
  const { return_to = "/", link = false } = await readJson(c)
  if (typeof return_to !== "string" || typeof link !== "boolean" || !isPathHere(return_to)) throw badRequest()
  await countStart(networkOf(addressOf(c)))
  const linking = link ? await needFreshUser(c) : null

  const going = { state: newSecret(), verifier: newSecret(), nonce: newSecret() }
  const browser = newSecret()
  await db
    .insertInto("auth_flow")
    .values({
      state_hash: hashSecret(going.state),
      browser_hash: hashSecret(browser),
      provider: name,
      verifier: going.verifier,
      nonce: going.nonce,
      return_to,
      user_id: linking?.user.id ?? null,
      expires_at: now() + TEN_MINUTES,
    })
    .execute()
  sendFlow(c, browser, TEN_MINUTES)
  return c.json({ url: authorizeUrl(name, going) })
})

/** A path in this app: one slash, then nothing a browser could read as another site. */
const isPathHere = (path: string) => path.length <= 512 && /^\/(?!\/)[!-~]*$/.test(path) && !path.includes("\\")

providerRoutes.get("/:provider/callback", async (c, next) => {
  const name = c.req.param("provider")
  if (!isOn(name)) return next()
  const flow = await useFlow(c, name)
  clearFlow(c)
  const back = new URL(flow?.return_to ?? "/", settings.url)
  try {
    if (!flow) throw new Failed("sign_in_expired")
    const person = await askWho(c, name, flow)
    if (flow.user_id) await linkTo(c, name, person, flow.user_id)
    else await signIn(c, await comeIn(c, name, person))
    return c.redirect(back.toString())
  } catch (error) {
    if (!(error instanceof Failed)) report(`${name} sign-in failed`, error)
    const page = flow?.user_id ? back : new URL("/sign-in", settings.url)
    page.searchParams.set("error", error instanceof Failed ? error.code : "sign_in_failed")
    return c.redirect(page.toString())
  }
})

/** Only the browser that started has the cookie, and only its first visit gets the row. */
async function useFlow(c: Ctx, name: ProviderName) {
  const state = c.req.query("state")
  const browser = readFlow(c)
  if (!state || !browser) return undefined
  return db
    .deleteFrom("auth_flow")
    .where("state_hash", "=", hashSecret(state)).where("browser_hash", "=", hashSecret(browser))
    .where("provider", "=", name).where("expires_at", ">", now())
    .returningAll()
    .executeTakeFirst()
}

async function askWho(c: Ctx, name: ProviderName, flow: Tables["auth_flow"]): Promise<Person> {
  const error = c.req.query("error")
  if (error !== undefined) throw new Failed(error === "access_denied" ? "sign_in_cancelled" : "sign_in_failed")
  const code = c.req.query("code")
  if (!code) throw new Failed("sign_in_failed")
  return whoIs(name, { code, verifier: flow.verifier, nonce: flow.nonce })
}

const findIdentity = (tx: Tx, name: ProviderName, person: Person) =>
  tx.selectFrom("auth_identity").select("user_id").where("provider", "=", name).where("provider_user_id", "=", person.id).executeTakeFirst()

/** Known by the provider's permanent id, never by email: a matching address proves nothing about who owns the account. */
const comeIn = (c: Ctx, name: ProviderName, person: Person): Promise<NewSession> =>
  db.transaction().execute(async (tx) => {
    const time = now()
    const known = await findIdentity(tx, name, person)
    if (known) {
      await tx.updateTable("auth_user").set({ updated_at: time }).where("id", "=", known.user_id).execute()
      // Unlinked while we waited for the row?
      if ((await findIdentity(tx, name, person))?.user_id !== known.user_id) throw new Failed("sign_in_failed")
      return makeSession(tx, c, known.user_id)
    }
    if (!person.email) throw new Failed("email_not_verified")
    const user = await tx
      .insertInto("auth_user")
      .values({ id: newId(), email: person.email, name: person.name, password_hash: null, created_at: time, updated_at: time })
      .onConflict((clash) => clash.column("email").doNothing())
      .returning("id")
      .executeTakeFirst()
    if (!user || !(await addIdentity(tx, name, person, user.id))) throw new Failed("account_exists")
    return makeSession(tx, c, user.id)
  })

/** False when this identity, or this user's place for this provider, is taken. */
async function addIdentity(tx: Tx, name: ProviderName, person: Person, userId: string) {
  const added = await tx
    .insertInto("auth_identity")
    .values({ provider: name, provider_user_id: person.id, user_id: userId, created_at: now() })
    .onConflict((clash) => clash.doNothing())
    .returning("user_id")
    .executeTakeFirst()
  return Boolean(added)
}

async function linkTo(c: Ctx, name: ProviderName, person: Person, userId: string) {
  const current = await currentUser(c)
  if (current?.user.id !== userId) throw new Failed("sign_in_expired")
  const added = await db.transaction().execute(async (tx) => {
    await holdUser(tx, current)
    if (await addIdentity(tx, name, person, userId)) return true
    if ((await findIdentity(tx, name, person))?.user_id !== userId) throw new Failed("already_linked")
    return false
  })
  if (added) mailNotice(current.user.email, `${name === "google" ? "Google" : "GitHub"} was linked to your account.`)
}
