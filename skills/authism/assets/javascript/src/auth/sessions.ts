import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import { PASSWORD, inOrder, waysOf } from "./accounts"
import { type SessionRow, type Tx, type UserRow, db, now } from "./db"
import { type Ctx, Refusal, addressOf, bearerOf, isApp, quietly } from "./http"
import { endInvitationsBy } from "./organizations"
import { hashSecret, newId, newSecret } from "./secrets"
import { mustConfirm, settings } from "./settings"

const HOUR = 3600
const DAY = 24 * HOUR
const IDLE = 7 * DAY
const LONGEST = 30 * DAY
const FRESH = 10 * 60

export type Current = { user: UserRow; session: SessionRow }
export type NewSession = { token: string; session: SessionRow }

// __Host- cookies can't be planted by a subdomain or a page without https.
const SESSION = settings.https ? "__Host-auth_session" : "auth_session"
const CODE = settings.https ? "__Host-auth_code" : "auth_code"
const FLOW = settings.https ? "__Host-auth_flow" : "auth_flow"
// A visit for an app has its own: any site can start one, and it must not take the place of a page's.
const APP_FLOW = settings.https ? "__Host-auth_app_flow" : "auth_app_flow"
const shared = { path: "/", httpOnly: true, secure: settings.https, sameSite: "Lax" } as const

/** Null for whatever can't be one of ours. */
export const asSecret = (value: string | undefined) => (value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null)
const readSecret = (c: Ctx, name: string) => asSecret(getCookie(c, name))

/** An app's own token, or a browser's cookie. Never one for want of the other. */
const readToken = (c: Ctx) => (isApp(c) ? asSecret(bearerOf(c)) : readSecret(c, SESSION))

/** A cookie for a browser. An app has no use for one: `newToken` puts it in the answer. */
export function sendSession(c: Ctx, token: string, session: SessionRow) {
  if (!isApp(c)) setCookie(c, SESSION, token, { ...shared, maxAge: session.expires_at - now() })
}
export function clearSession(c: Ctx) {
  if (!isApp(c)) deleteCookie(c, SESSION, shared)
}
/** For the answer: only an app ever reads its token there. */
export const newToken = (c: Ctx, { token }: NewSession) => (isApp(c) ? { token } : {})

export const readFlows = (c: Ctx) => [readSecret(c, FLOW), readSecret(c, APP_FLOW)].filter((secret) => secret !== null)
export const sendFlow = (c: Ctx, secret: string, maxAge: number, toApp: boolean) => setCookie(c, toApp ? APP_FLOW : FLOW, secret, { ...shared, maxAge })
/** The browser that asked for a code. */
export const readCoder = (c: Ctx) => readSecret(c, CODE)
export const sendCoder = (c: Ctx, secret: string, maxAge: number) => setCookie(c, CODE, secret, { ...shared, maxAge })
export const clearCoder = (c: Ctx) => void deleteCookie(c, CODE, shared)
export const clearFlow = (c: Ctx, toApp: boolean) => void deleteCookie(c, toApp ? APP_FLOW : FLOW, shared)

/** Who is signed in, or null. This is the check for your own endpoints too. */
export async function currentUser(c: Ctx): Promise<Current | null> {
  const token = readToken(c)
  if (!token) return null
  const time = now()
  let session = await db
    .selectFrom("auth_session").selectAll()
    .where("token_hash", "=", hashSecret(token)).where("expires_at", ">", time)
    .executeTakeFirst()
  if (!session) return null
  if (session.last_used_at <= time - HOUR) {
    // No row back: it was ended, or got another token, a moment ago.
    session = await db
      .updateTable("auth_session")
      .set({ last_used_at: time, expires_at: Math.min(time + IDLE, session.created_at + LONGEST) })
      .where("id", "=", session.id).where("token_hash", "=", session.token_hash).returningAll()
      .executeTakeFirst()
    if (!session) return null
    sendSession(c, token, session)
  }
  const user = await db.selectFrom("auth_user").selectAll().where("id", "=", session.user_id).executeTakeFirst()
  return user ? { user, session } : null
}

const signedOut = () => new Refusal(401, "signed_out", "Sign in first.")

export async function needUser(c: Ctx): Promise<Current> {
  const current = await currentUser(c)
  if (!current) throw signedOut()
  return current
}

/** For big changes: signed in within the last 10 minutes. */
export async function needFreshUser(c: Ctx): Promise<Current> {
  const current = await needUser(c)
  mustBeFresh(current)
  return current
}

export function mustBeFresh({ session }: Current) {
  if (session.created_at <= now() - FRESH) throw new Refusal(403, "sign_in_again", "Sign in again to do this.")
}

/**
 * The first step of every transaction that changes an account for someone who is signed in. Updating the
 * user's row makes such transactions wait for each other; then this very cookie must still open the session.
 * An unlink keeps the session and changes its token, so the row alone says too little.
 */
export async function holdUser(tx: Tx, { user, session }: Current): Promise<UserRow> {
  const held = await tx
    .updateTable("auth_user").set({ updated_at: now() }).where("id", "=", user.id).returningAll()
    .executeTakeFirst()
  const alive = await tx.selectFrom("auth_session").select("id").where("id", "=", session.id).where("token_hash", "=", session.token_hash).executeTakeFirst()
  if (!held || !alive) throw signedOut()
  return held
}

/** Headers arrive as one character per byte. What is not UTF-8 becomes U+FFFD. */
const readUserAgent = (raw: string | undefined) => (raw ? [...Buffer.from(raw, "latin1").toString("utf8")].slice(0, 400).join("") : null)

/** An address somebody typed, that nobody proved. An account without an email has nothing to prove. */
export const isUnproven = (user: UserRow): user is UserRow & { email: string } => user.email !== null && user.email_confirmed_at === null
export const mustProve = (user: UserRow): user is UserRow & { email: string } => mustConfirm && isUnproven(user)

/**
 * A provider proved this address, but nobody has shown its inbox here. An earlier holder of the address may
 * have come first, so a password and another email wait for the inbox: with either they would keep the account.
 */
export const mustShowInbox = (user: UserRow): user is UserRow & { email: string } =>
  user.email !== null && user.email_confirmed_at !== null && !user.from_mail

/** Undefined when the email has an account already: the unique column decides between two at once. */
export function addUser(tx: Tx, user: Omit<UserRow, "id" | "created_at" | "updated_at">) {
  const time = now()
  return tx
    .insertInto("auth_user")
    .values({ id: newId(), ...user, created_at: time, updated_at: time })
    .onConflict((clash) => clash.column("email").doNothing())
    .returningAll()
    .executeTakeFirst()
}

/** Always a new token: one that a browser brought along is never taken over. */
export async function makeSession(tx: Tx, c: Ctx, userId: string, provider: string | null = null): Promise<NewSession> {
  const token = newSecret()
  const time = now()
  const session = {
    id: newId(),
    token_hash: hashSecret(token),
    user_id: userId,
    created_at: time,
    last_used_at: time,
    expires_at: time + IDLE,
    ip: addressOf(c),
    user_agent: readUserAgent(c.req.header("user-agent")),
    provider,
  }
  await tx.insertInto("auth_session").values(session).execute()
  return { token, session }
}

/** A new token for the same session. A copy of the old cookie opens nothing after that. */
export async function changeToken(tx: Tx, sessionId: string): Promise<NewSession> {
  const token = newSecret()
  const session = await tx.updateTable("auth_session").set({ token_hash: hashSecret(token) }).where("id", "=", sessionId).returningAll().executeTakeFirst()
  if (!session) throw signedOut() // Another sign-in in this browser took its place a moment ago.
  return { token, session }
}

/** After the transaction: ends the session this browser or app had, and gives it the new one. */
export async function signIn(c: Ctx, { token, session }: NewSession) {
  await quietly("an old session was not ended", deleteSession(c))
  sendSession(c, token, session)
}

/** Signs in, and answers with who that is. */
export async function answerSignedIn(c: Ctx, user: UserRow, made: NewSession) {
  await signIn(c, made)
  return c.json({ user: await showUser(user), session: showSession(made.session, made.session.id), ...newToken(c, made) })
}

/** After whatever else changes this account right now, so that neither trips over the other. */
export async function signOut(c: Ctx) {
  const token = readToken(c)
  // Before the wait: an unlink that is under way gives this session another token.
  const session = token && (await db.selectFrom("auth_session").select(["id", "user_id"]).where("token_hash", "=", hashSecret(token)).executeTakeFirst())
  if (session) await db.transaction().execute(async (tx) => {
    await tx.updateTable("auth_user").set({ updated_at: now() }).where("id", "=", session.user_id).execute()
    await tx.deleteFrom("auth_session").where("id", "=", session.id).execute()
  })
  clearSession(c)
}

async function deleteSession(c: Ctx) {
  const token = readToken(c)
  if (token) await db.deleteFrom("auth_session").where("token_hash", "=", hashSecret(token)).execute()
}

/**
 * The first proof from the inbox of an account that nobody proved, or that only a provider did. Whoever used
 * it before may have been someone else, such as an earlier holder of the address, so everything that opens it
 * goes, and no provider links itself again. The one that this browser came in with is this person's own.
 * Returns what went.
 */
export async function takeBack(tx: Tx, c: Ctx, userId: string) {
  const own = (await cameWith(tx, c, userId)) ?? ""
  const gone = inOrder(await tx.deleteFrom("auth_account").where("user_id", "=", userId).where("provider", "!=", own).returning("provider").execute())
  await tx.updateTable("auth_user")
    .set({ email_confirmed_at: now(), from_mail: 1, ...(gone.some((name) => name !== PASSWORD) && { auto_link: 0 }) })
    .where("id", "=", userId).execute()
  return gone
}

/** The provider that this browser came into this very account with, if it is still signed in. */
export async function cameWith(tx: Tx, c: Ctx, userId: string) {
  const token = readToken(c)
  const session = token && (await tx
    .selectFrom("auth_session").select("provider")
    .where("token_hash", "=", hashSecret(token)).where("user_id", "=", userId).where("expires_at", ">", now())
    .executeTakeFirst())
  return session ? session.provider : null
}

/**
 * Every session, except perhaps this one, every invitation they sent, and every link but the resets. Those, and codes, end only with a finished
 * reset: they are how the owner of the inbox gets in, whoever else is in the account now.
 */
export async function endEverything(tx: Tx, userId: string, except = "") {
  await tx.deleteFrom("auth_session").where("user_id", "=", userId).where("id", "!=", except).execute()
  await tx.deleteFrom("auth_token").where("user_id", "=", userId).where("purpose", "!=", "reset_password").execute()
  if (settings.organizations) await endInvitationsBy(tx, userId)
}

export const showSession = (session: SessionRow, currentId: string) => ({
  id: session.id,
  created_at: session.created_at,
  last_used_at: session.last_used_at,
  expires_at: session.expires_at,
  ip: session.ip,
  user_agent: session.user_agent,
  current: session.id === currentId,
})

export async function showUser(user: UserRow) {
  const ways = await waysOf(user.id)
  return {
    id: user.id,
    email: user.email,
    email_confirmed: user.email_confirmed_at !== null,
    name: user.name,
    picture: user.picture,
    created_at: user.created_at,
    has_password: ways.includes(PASSWORD),
    providers: ways.filter((name) => name !== PASSWORD),
  }
}
