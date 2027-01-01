// Going to a provider, coming back, and deciding whose account that is.
import { Hono } from "hono"
import { namesOfWays } from "./accounts"
import { invalidAppCode, makeAppCode, needVerifier, readAppCode, useAppCode } from "./apps"
import { type Tables, type Tx, type UserRow, db, now } from "./db"
import { type Ctx, type Env, Refusal, addressOf, badRequest, bodyOf, isApp, networkOf, readFields, readSoon, report, tooLarge } from "./http"
import { countStart } from "./limits"
import { mailNotice } from "./mail"
import { type Person, authorizeUrl, extras, isCancel, isOn, nameOf, postsBack, whoIs } from "./providers"
import { hashSecret, newSecret } from "./secrets"
import { type Current, type NewSession, addUser, answerSignedIn, clearFlow, currentUser, holdUser, makeSession, mustProve, needFreshUser, readFlows, sendFlow, signIn } from "./sessions"
import { askToConfirm } from "./routes-email"
import { isKnown, settings } from "./settings"

export const providerRoutes = new Hono<Env>()

const TEN_MINUTES = 600
type Flow = Tables["auth_flow"]

/** Ends a visit with one of the fixed codes the sign-in page knows. */
class Failed extends Error {
  constructor(public code: "sign_in_cancelled" | "sign_in_expired" | "sign_in_failed" | "account_exists" | "already_linked" | "confirm_email") {
    super(code)
  }
}

/** A plain link: `<a href="/auth/sign-in/google">`. An app opens it in the phone's browser, with its own address. */
providerRoutes.get("/sign-in/:provider", (c, next) => leave(c, next, "sign_in"))

/** Only for an app: finds out who the person is at the provider. The app then links it, with its own token. */
providerRoutes.get("/providers/:provider", (c, next) => leave(c, next, "link"))

/**
 * It must be a person going there. Whatever only reads ahead or looks finds nothing, or it would take the
 * place of a visit that is under way.
 */
async function leave(c: Ctx, next: () => Promise<void>, purpose: "sign_in" | "link") {
  const name = c.req.param("provider")!
  if (!isKnown(name) || !isVisit(c)) return next()
  if (!isOn(name)) throw notSetUp()
  if (isApp(c)) throw badRequest() // The phone's browser goes here, not the app.
  const asked = c.req.query("redirect_url")
  const toApp = isAppUrl(asked)
  // Another site can't sign anyone in here: its link leads to the page where the person chooses. A phone's
  // browser may call the app another site too. That is fine: only the app gets something, and only for its own start.
  if (!toApp && !["same-origin", "none", undefined].includes(c.req.header("sec-fetch-site"))) return c.redirect(`${settings.url}/sign-in`)
  if (!toApp && purpose === "link") throw badRequest()
  const redirect_url = toApp ? asked : needPath(asked)
  const code_challenge = needChallenge(c, toApp)
  try {
    return c.redirect(await leaveFor(c, { provider: name, purpose, redirect_url, code_challenge }))
  } catch (error) {
    const full = error instanceof Refusal && error.code === "too_many_requests"
    if (!full) report(`leaving for ${name} failed`, error)
    return c.redirect(here(withQuery(toApp ? redirect_url : "/sign-in", "error", full ? "too_many_requests" : "sign_in_failed")))
  }
}

const isAppUrl = (asked: unknown): asked is string => typeof asked === "string" && settings.appUrls.includes(asked)

/** An app always needs one, and only S256: the code alone must be worth nothing. A page never does. */
function needChallenge(c: Ctx, toApp: boolean) {
  const [challenge, method] = [c.req.query("code_challenge"), c.req.query("code_challenge_method")]
  if (!toApp && challenge === undefined && method === undefined) return null
  if (!toApp || !/^[A-Za-z0-9_-]{43}$/.test(challenge ?? "") || (method ?? "S256") !== "S256") throw badRequest()
  return challenge!
}

/** Linking changes an account, so it takes a POST from our own page, which then goes to `url`. */
providerRoutes.post("/providers/:provider", async (c, next) => {
  const name = c.req.param("provider")
  if (!isKnown(name)) return next()
  if (!isOn(name)) throw notSetUp()
  // The browser an app opens has none of its cookies. It starts with the link above.
  if (isApp(c)) throw badRequest()
  const redirect_url = needPath(bodyOf(c).redirect_url)
  const current = await needFreshUser(c)
  return c.json({ url: await leaveFor(c, { provider: name, purpose: "link", redirect_url, code_challenge: null }, current) })
})

/** Browsers say what a request is for. Programs and old browsers say nothing. */
const isVisit = (c: Ctx) =>
  c.req.method !== "HEAD" && (c.req.header("sec-fetch-dest") ?? "document") === "document" && !c.req.header("sec-purpose")?.startsWith("prefetch")

/** Remembers the visit, gives this browser its cookie, and returns the provider's address. */
async function leaveFor(c: Ctx, going: Pick<Flow, "provider" | "purpose" | "redirect_url" | "code_challenge">, current?: Current) {
  await countStart(networkOf(addressOf(c)))
  const sent = { state: newSecret(), verifier: newSecret(), nonce: newSecret() }
  const browser = newSecret()
  const url = await authorizeUrl(going.provider, sent)
  await db.transaction().execute(async (tx) => {
    // Whoever is linking may have been signed out, or deleted, while the provider was asked for its address.
    const user = current && (await holdUser(tx, current))
    await tx
      .insertInto("auth_flow")
      .values({
        ...going,
        state_hash: hashSecret(sent.state),
        browser_hash: hashSecret(browser),
        verifier: sent.verifier,
        nonce: sent.nonce,
        user_id: user?.id ?? null,
        expires_at: now() + TEN_MINUTES,
      })
      .execute()
  })
  sendFlow(c, browser, TEN_MINUTES, going.code_challenge !== null)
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
  if (isApp(c)) throw badRequest()
  let flow: Flow | undefined
  try {
    flow = await useFlow(c, name)
    // Any site can send someone here. Another visit of theirs, still under way, must not end with it.
    if (!flow) throw new Failed("sign_in_expired")
    clearFlow(c, flow.code_challenge !== null)
    const person = await askWho(c, name, flow)
    const { redirect_url, code_challenge, user_id } = flow
    if (user_id) await linkTo(c, name, person, user_id)
    else if (flow.purpose === "link") {
      const code = await db.transaction().execute((tx) => makeAppCode(tx, code_challenge!, { purpose: "app_link", provider: name, provider_user_id: person.id }))
      return c.redirect(withQuery(redirect_url, "code", code))
    }
    else {
      // An app gets a code to trade. The browser it came through stays as it is, signed in or not.
      const { user, made } = await comeIn<string | NewSession>(name, person, (tx, userId) =>
        code_challenge ? makeAppCode(tx, code_challenge, { purpose: "app_sign_in", user_id: userId, provider: name }) : makeSession(tx, c, userId, name))
      if (!made) {
        if (user.email) await askToConfirm(c, { ...user, email: user.email })
        throw new Failed("confirm_email")
      }
      if (typeof made === "string") return c.redirect(withQuery(redirect_url, "code", made))
      await signIn(c, made)
    }
    return c.redirect(here(redirect_url))
  } catch (error) {
    if (!(error instanceof Failed)) report(`${name} sign-in failed`, error)
    return c.redirect(here(withQuery(flow?.user_id || flow?.code_challenge ? flow.redirect_url : "/sign-in", "error", error instanceof Failed ? error.code : "sign_in_failed")))
  }
})

/** An app's address is whole already. */
const here = (where: string) => (where.startsWith("/") ? settings.url + where : where)

/** The address with this in its query, in place of one it had. Everything else stays as it was written. */
function withQuery(path: string, name: "error" | "code", value: string) {
  const [rest = "", ...hash] = path.split("#")
  const [page = "", ...query] = rest.split("?")
  const kept = query.join("?").split("&").filter((part) => part && !new URLSearchParams(part).has(name))
  return `${page}?${[...kept, `${name}=${value}`].join("&")}${hash.length ? `#${hash.join("#")}` : ""}`
}

/** Only the browser that started has the cookie, and only its first visit gets the row. */
async function useFlow(c: Ctx, name: string) {
  const state = c.req.query("state")
  const browsers = readFlows(c)
  if (!state || !browsers.length) return undefined
  return db
    .deleteFrom("auth_flow")
    .where("state_hash", "=", hashSecret(state)).where("browser_hash", "in", browsers.map(hashSecret))
    .where("provider", "=", name).where("expires_at", ">", now())
    .returningAll()
    .executeTakeFirst()
}

async function askWho(c: Ctx, name: string, flow: Flow): Promise<Person> {
  const error = c.req.query("error")
  if (error !== undefined) throw new Failed(isCancel(name, error) ? "sign_in_cancelled" : "sign_in_failed")
  const code = c.req.query("code")
  if (!code) throw new Failed("sign_in_failed")
  const query = Object.fromEntries(extras(name).map((extra) => [extra, c.req.query(extra) ?? ""]))
  return whoIs(name, { code, verifier: flow.verifier, nonce: flow.nonce, query })
}

const findIdentity = (tx: Tx | typeof db, name: string, person: Pick<Person, "id">) =>
  tx.selectFrom("auth_account").select("user_id").where("provider", "=", name).where("provider_user_id", "=", person.id).executeTakeFirst()

/**
 * Known by the provider's permanent id. Someone new whose email has an account comes into that one only
 * when both sides are proven: the account's address, and the provider's word for it.
 */
async function comeIn<T>(name: string, person: Person, open: Open<T>): Promise<{ user: UserRow; made: T | null }> {
  try {
    return await comeInOnce(name, person, open)
  } catch (error) {
    // Two first visits at the same moment: the other one was quicker, and this person is known by now.
    if (!(error instanceof Failed) || error.code !== "account_exists" || !(await findIdentity(db, name, person))) throw error
    return comeInOnce(name, person, open)
  }
}

/** What this person gets, a session or a code, in the same transaction. */
type Open<T> = (tx: Tx, userId: string) => Promise<T>

async function comeInOnce<T>(name: string, person: Person, open: Open<T>) {
  const { user, made, joined, others } = await db.transaction().execute(async (tx) => {
    const known = await findIdentity(tx, name, person)
    if (known) {
      const user = await tx.updateTable("auth_user").set({ updated_at: now() }).where("id", "=", known.user_id).returningAll().executeTakeFirst()
      // Unlinked while we waited for the row?
      if (!user || (await findIdentity(tx, name, person))?.user_id !== known.user_id) throw new Failed("sign_in_failed")
      return { user, joined: false, others: [], made: mustProve(user) ? null : await open(tx, user.id) }
    }
    const joined = person.email && settings.linkByEmail ? await openAccount(tx, person.email) : undefined
    // An address that nobody proved is not kept: it would take the place of whoever it belongs to.
    if (person.claimed && (await hasAccount(tx, person.claimed))) throw new Failed("account_exists")
    const user = joined ?? (await addUser(tx, {
      email: person.email, email_confirmed_at: person.email ? now() : null, from_mail: 0, auto_link: 1,
      name: person.name, picture: person.picture,
    }))
    // Taken, by an account that this may not open, or that has another one of this provider.
    if (!user || !(await addIdentity(tx, name, person, user.id))) throw new Failed("account_exists")
    const others = joined ? await namesOfWays(tx, user.id, name) : []
    return { user, joined: Boolean(joined), others, made: await open(tx, user.id) }
  })
  if (joined) mailNotice(user, `${nameOf(name)} was linked to your account, because it has the same email.`, "unlink", others)
  return { user, made }
}

/** The account a proven email opens. One write, so that it is still true while we hold the row. */
const openAccount = (tx: Tx, email: string) =>
  tx.updateTable("auth_user").set({ updated_at: now() })
    .where("email", "=", email).where("email_confirmed_at", "is not", null).where("auto_link", "=", 1)
    .returningAll().executeTakeFirst()

const hasAccount = (tx: Tx, email: string) => tx.selectFrom("auth_user").select("id").where("email", "=", email).executeTakeFirst()

/** False when this identity, or this user's place for this provider, is taken. */
async function addIdentity(tx: Tx, name: string, person: Pick<Person, "id">, userId: string) {
  const added = await tx
    .insertInto("auth_account")
    .values({ provider: name, provider_user_id: person.id, user_id: userId, password_hash: null, created_at: now() })
    .onConflict((clash) => clash.doNothing())
    .returning("user_id")
    .executeTakeFirst()
  return Boolean(added)
}

async function linkTo(c: Ctx, name: string, person: Person, userId: string) {
  const current = await currentUser(c)
  if (current?.user.id !== userId) throw new Failed("sign_in_expired")
  const linked = await link(name, person, current).catch((error) => {
    throw error instanceof Refusal ? new Failed("sign_in_expired") : error // Signed out a moment ago.
  })
  if (!linked) throw new Failed("already_linked")
}

/** False when it is someone else's, or this account has another one there. */
async function link(name: string, person: Pick<Person, "id">, current: Current, first = async (_: Tx) => {}) {
  const added = await db.transaction().execute(async (tx) => {
    const { id } = await holdUser(tx, current)
    await first(tx)
    if (await addIdentity(tx, name, person, id)) return "new"
    return (await findIdentity(tx, name, person))?.user_id === id ? "there" : null
  })
  if (added === "new") mailNotice(current.user, `${nameOf(name)} was linked to your account.`, "unlink")
  return added !== null
}

/** Only for apps: the answer holds the token. The account and the code were settled when the browser came back. */
providerRoutes.post("/sign-in/token", async (c) => {
  if (!isApp(c)) throw badRequest()
  const fields = readFields(c, "code", "code_verifier")
  const row = await readAppCode(fields.code, needVerifier(fields.code_verifier), "app_sign_in")
  const { user, made } = await db.transaction().execute(async (tx) => {
    const user = await tx.updateTable("auth_user").set({ updated_at: now() }).where("id", "=", row.user_id).returningAll().executeTakeFirst()
    if (!user) throw invalidAppCode()
    await useAppCode(tx, row)
    return { user, made: await makeSession(tx, c, user.id, row.provider) }
  })
  return answerSignedIn(c, user, made)
})

/** The app's own token says whose account it is, so a code that someone else started is worth nothing here. */
providerRoutes.post("/providers/:provider/finish", async (c, next) => {
  const name = c.req.param("provider")
  if (!isKnown(name)) return next()
  if (!isOn(name)) throw notSetUp()
  if (!isApp(c)) throw badRequest()
  const fields = readFields(c, "code", "code_verifier")
  const verifier = needVerifier(fields.code_verifier)
  const current = await needFreshUser(c)
  const row = await readAppCode(fields.code, verifier, "app_link")
  if (row.provider !== name) throw invalidAppCode()
  if (!(await link(name, { id: row.provider_user_id! }, current, (tx) => useAppCode(tx, row))))
    throw new Refusal(409, "already_linked", "That account is linked already, here or to someone else.")
  return c.json({ ok: true })
})

/**
 * Apple comes back with a form, as another site's POST. That brings no cookies, so it only turns into the
 * usual visit, which does all the checking.
 */
export const formCallback = new Hono<Env>()
formCallback.post("/sign-in/:provider/callback", async (c, next) => {
  const name = c.req.param("provider")
  if (!postsBack(name)) return next()
  if (isApp(c)) throw badRequest()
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
