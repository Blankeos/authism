// Going to a provider, coming back, and deciding whose account that is.
import { Hono } from "hono"
import { type Tables, type Tx, type UserRow, db, now } from "./db"
import { type Ctx, type Env, Refusal, addressOf, badRequest, bodyOf, networkOf, readSoon, report, tooLarge } from "./http"
import { countStart } from "./limits"
import { PASSWORD } from "./emails/notice"
import { mailNotice } from "./mail"
import { type Person, authorizeUrl, extras, isCancel, isOn, nameOf, postsBack, whoIs } from "./providers"
import { hashSecret, newSecret } from "./secrets"
import { type NewSession, addUser, clearFlow, currentUser, holdUser, makeSession, mustProve, needFreshUser, readFlow, sendFlow, signIn } from "./sessions"
import { askToConfirm } from "./routes-email"
import { isKnown, settings } from "./settings"

export const providerRoutes = new Hono<Env>()

const TEN_MINUTES = 600

/** Ends a visit with one of the fixed codes the sign-in page knows. */
class Failed extends Error {
  constructor(public code: "sign_in_cancelled" | "sign_in_expired" | "sign_in_failed" | "account_exists" | "already_linked" | "confirm_email") {
    super(code)
  }
}

/**
 * A plain link: `<a href="/auth/sign-in/google">`. It must be a person going there. Whatever only reads ahead
 * or looks finds nothing, or it would take the place of a visit that is under way.
 */
providerRoutes.get("/sign-in/:provider", async (c, next) => {
  const name = c.req.param("provider")
  if (!isKnown(name) || !isVisit(c)) return next()
  if (!isOn(name)) throw notSetUp()
  // Another site can't sign anyone in here: its link leads to the page where the person chooses.
  if (!["same-origin", "none", undefined].includes(c.req.header("sec-fetch-site"))) return c.redirect(`${settings.url}/sign-in`)
  const return_to = needPath(c.req.query("return_to"))
  try {
    return c.redirect(await leaveFor(c, name, return_to, null))
  } catch (error) {
    const full = error instanceof Refusal && error.code === "too_many_requests"
    if (!full) report(`leaving for ${name} failed`, error)
    return c.redirect(settings.url + withError("/sign-in", full ? "too_many_requests" : "sign_in_failed"))
  }
})

/** Linking changes an account, so it takes a POST from our own page, which then goes to `url`. */
providerRoutes.post("/providers/:provider", async (c, next) => {
  const name = c.req.param("provider")
  if (!isKnown(name)) return next()
  if (!isOn(name)) throw notSetUp()
  const return_to = needPath(bodyOf(c).return_to)
  const { user } = await needFreshUser(c)
  return c.json({ url: await leaveFor(c, name, return_to, user.id) })
})

/** Browsers say what a request is for. Programs and old browsers say nothing. */
const isVisit = (c: Ctx) =>
  c.req.method !== "HEAD" && (c.req.header("sec-fetch-dest") ?? "document") === "document" && !c.req.header("sec-purpose")?.startsWith("prefetch")

/** Remembers the visit, gives this browser its cookie, and returns the provider's address. */
async function leaveFor(c: Ctx, name: string, return_to: string, userId: string | null) {
  await countStart(networkOf(addressOf(c)))
  const going = { state: newSecret(), verifier: newSecret(), nonce: newSecret() }
  const browser = newSecret()
  const url = await authorizeUrl(name, going)
  await db
    .insertInto("auth_flow")
    .values({
      state_hash: hashSecret(going.state),
      browser_hash: hashSecret(browser),
      provider: name,
      verifier: going.verifier,
      nonce: going.nonce,
      return_to,
      user_id: userId,
      expires_at: now() + TEN_MINUTES,
    })
    .execute()
  sendFlow(c, browser, TEN_MINUTES)
  return url
}

const notSetUp = () => new Refusal(404, "method_off", "That way of signing in is not set up here.")

/** A path in this app: one slash, then nothing a browser could read as another site. */
const isPathHere = (path: string) => path.length <= 512 && /^\/(?!\/)[!-~]*$/.test(path) && !path.includes("\\")

function needPath(asked: unknown) {
  const path = asked ?? "/"
  if (typeof path !== "string" || !isPathHere(path)) throw badRequest()
  return path
}

providerRoutes.get("/sign-in/:provider/callback", async (c, next) => {
  const name = c.req.param("provider")
  // A look with HEAD, as some previews and scanners do, must not use the visit up.
  if (!isKnown(name) || c.req.method === "HEAD") return next()
  if (!isOn(name)) throw notSetUp()
  let flow: Tables["auth_flow"] | undefined
  clearFlow(c)
  try {
    flow = await useFlow(c, name)
    if (!flow) throw new Failed("sign_in_expired")
    const person = await askWho(c, name, flow)
    if (flow.user_id) await linkTo(c, name, person, flow.user_id)
    else {
      const { user, made } = await comeIn(c, name, person)
      if (!made) {
        if (user.email) await askToConfirm(c, { ...user, email: user.email })
        throw new Failed("confirm_email")
      }
      await signIn(c, made)
    }
    return c.redirect(settings.url + flow.return_to)
  } catch (error) {
    if (!(error instanceof Failed)) report(`${name} sign-in failed`, error)
    return c.redirect(settings.url + withError(flow?.user_id ? flow.return_to : "/sign-in", error instanceof Failed ? error.code : "sign_in_failed"))
  }
})

/** The path with this error in its query, in place of one it had. Everything else stays as it was written. */
function withError(path: string, code: string) {
  const [rest = "", ...hash] = path.split("#")
  const [page = "", ...query] = rest.split("?")
  const kept = query.join("?").split("&").filter((part) => part && !new URLSearchParams(part).has("error"))
  return `${page}?${[...kept, `error=${code}`].join("&")}${hash.length ? `#${hash.join("#")}` : ""}`
}

/** Only the browser that started has the cookie, and only its first visit gets the row. */
async function useFlow(c: Ctx, name: string) {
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

async function askWho(c: Ctx, name: string, flow: Tables["auth_flow"]): Promise<Person> {
  const error = c.req.query("error")
  if (error !== undefined) throw new Failed(isCancel(name, error) ? "sign_in_cancelled" : "sign_in_failed")
  const code = c.req.query("code")
  if (!code) throw new Failed("sign_in_failed")
  const query = Object.fromEntries(extras(name).map((extra) => [extra, c.req.query(extra) ?? ""]))
  return whoIs(name, { code, verifier: flow.verifier, nonce: flow.nonce, query })
}

const findIdentity = (tx: Tx | typeof db, name: string, person: Person) =>
  tx.selectFrom("auth_identity").select("user_id").where("provider", "=", name).where("provider_user_id", "=", person.id).executeTakeFirst()

/**
 * Known by the provider's permanent id. Someone new whose email has an account comes into that one only
 * when both sides are proven: the account's address, and the provider's word for it.
 */
async function comeIn(c: Ctx, name: string, person: Person): Promise<{ user: UserRow; made: NewSession | null }> {
  try {
    return await comeInOnce(c, name, person)
  } catch (error) {
    // Two first visits at the same moment: the other one was quicker, and this person is known by now.
    if (!(error instanceof Failed) || error.code !== "account_exists" || !(await findIdentity(db, name, person))) throw error
    return comeInOnce(c, name, person)
  }
}

async function comeInOnce(c: Ctx, name: string, person: Person) {
  const { user, made, joined, others } = await db.transaction().execute(async (tx) => {
    const known = await findIdentity(tx, name, person)
    if (known) {
      const user = await tx.updateTable("auth_user").set({ updated_at: now() }).where("id", "=", known.user_id).returningAll().executeTakeFirst()
      // Unlinked while we waited for the row?
      if (!user || (await findIdentity(tx, name, person))?.user_id !== known.user_id) throw new Failed("sign_in_failed")
      return { user, joined: false, others: [], made: mustProve(user) ? null : await makeSession(tx, c, user.id, name) }
    }
    const joined = person.email && settings.linkByEmail ? await openAccount(tx, person.email) : undefined
    // An address that nobody proved is not kept: it would take the place of whoever it belongs to.
    if (person.claimed && (await hasAccount(tx, person.claimed))) throw new Failed("account_exists")
    const user = joined ?? (await addUser(tx, {
      email: person.email, email_confirmed_at: person.email ? now() : null, from_mail: 0, auto_link: 1,
      name: person.name, picture: person.picture, password_hash: null,
    }))
    // Taken, by an account that this may not open, or that has another one of this provider.
    if (!user || !(await addIdentity(tx, name, person, user.id))) throw new Failed("account_exists")
    const others = joined ? (await identitiesOf(tx, user.id)).filter((one) => one !== name) : []
    return { user, joined: Boolean(joined), others, made: await makeSession(tx, c, user.id, name) }
  })
  if (joined) mailNotice(user, `${nameOf(name)} was linked to your account, because it has the same email.`, "unlink", [...(user.password_hash ? [PASSWORD] : []), ...others.map(nameOf)])
  return { user, made }
}

const identitiesOf = async (tx: Tx, userId: string) =>
  (await tx.selectFrom("auth_identity").select("provider").where("user_id", "=", userId).orderBy("provider").execute()).map((one) => one.provider)

/** The account a proven email opens. One write, so that it is still true while we hold the row. */
const openAccount = (tx: Tx, email: string) =>
  tx.updateTable("auth_user").set({ updated_at: now() })
    .where("email", "=", email).where("email_confirmed_at", "is not", null).where("auto_link", "=", 1)
    .returningAll().executeTakeFirst()

const hasAccount = (tx: Tx, email: string) => tx.selectFrom("auth_user").select("id").where("email", "=", email).executeTakeFirst()

/** False when this identity, or this user's place for this provider, is taken. */
async function addIdentity(tx: Tx, name: string, person: Person, userId: string) {
  const added = await tx
    .insertInto("auth_identity")
    .values({ provider: name, provider_user_id: person.id, user_id: userId, created_at: now() })
    .onConflict((clash) => clash.doNothing())
    .returning("user_id")
    .executeTakeFirst()
  return Boolean(added)
}

async function linkTo(c: Ctx, name: string, person: Person, userId: string) {
  const current = await currentUser(c)
  if (current?.user.id !== userId) throw new Failed("sign_in_expired")
  const added = await db.transaction().execute(async (tx) => {
    await holdUser(tx, current).catch((error) => {
      throw error instanceof Refusal ? new Failed("sign_in_expired") : error // Signed out a moment ago.
    })
    if (await addIdentity(tx, name, person, userId)) return true
    if ((await findIdentity(tx, name, person))?.user_id !== userId) throw new Failed("already_linked")
    return false
  })
  if (added) mailNotice(current.user, `${nameOf(name)} was linked to your account.`, "unlink")
}

/**
 * Apple comes back with a form, as another site's POST. That brings no cookies, so it only turns into the
 * usual visit, which does all the checking.
 */
export const formCallback = new Hono<Env>()
formCallback.post("/sign-in/:provider/callback", async (c, next) => {
  const name = c.req.param("provider")
  if (!postsBack(name)) return next()
  const bytes = c.req.raw.body ? await readSoon(c.req.raw.body) : new Uint8Array()
  if (!bytes) throw tooLarge()
  const form = new URLSearchParams(new TextDecoder().decode(bytes))
  const page = new URL(`/auth/sign-in/${name}/callback`, settings.url)
  for (const field of ["state", "code", "error", ...extras(name)]) {
    const value = form.get(field) ?? (field === "name" ? nameIn(form.get("user")) : null)
    if (value) page.searchParams.set(field, value)
  }
  return c.redirect(page.toString(), 303)
})

/** Apple tells the name only here, only the first time, inside JSON. The email beside it stays out of the address. */
function nameIn(user: string | null) {
  try {
    const { firstName, lastName } = JSON.parse(user ?? "").name
    const name = [firstName, lastName].filter((part) => typeof part === "string").join(" ")
    return [...name.toWellFormed()].slice(0, 100).join("")
  } catch {
    return null
  }
}
