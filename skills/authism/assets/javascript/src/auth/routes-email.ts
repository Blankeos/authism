// Signing up, signing in, resetting: everything that starts from an email address.
import { Hono } from "hono"
import { type UserRow, db, now } from "./db"
import { type Ctx, type Env, Refusal, addressOf, networkOf, readFields } from "./http"
import { countAsker, countPassword, countSignIn, countSignUp, forgiveReset, forgiveSignIn } from "./limits"
import { invalidToken, readLink, useLink } from "./links"
import { mailConfirm, mailNotice, mailReset, mailSignUp } from "./mail"
import { checkPassword, hashPassword, isOutdated } from "./password"
import { nameOf } from "./providers"
import { addUser, cameWith, endEverything, makeSession, mustProve, showSession, showUser, signIn } from "./sessions"
import { mailIsOn, mustConfirm } from "./settings"
import { needEmail, needGoodPassword, needName, readEmail } from "./words"

export const emailRoutes = new Hono<Env>()

export const emailTaken = () => new Refusal(409, "email_taken", "That email already has an account.")
export function needMail() {
  if (!mailIsOn) throw new Refusal(404, "method_off", "Email is not set up here.")
}

emailRoutes.post("/sign-up", async (c) => {
  if (!mustConfirm) return signUpAtOnce(c)
  const fields = readFields(c, "email")
  const email = needEmail(fields.email)
  await countAsker(networkOf(addressOf(c)))
  mailSignUp(email)
  return c.json({ ok: true })
})

/** With confirmation off: in straight away, and the address stays marked as unproven. */
async function signUpAtOnce(c: Ctx) {
  const fields = readFields(c, "email", "password", "name?")
  const email = needEmail(fields.email)
  needGoodPassword(fields.password, email)
  const name = needName(fields.name)
  await countSignUp(networkOf(addressOf(c)))
  const password_hash = await hashPassword(fields.password)
  const { user, made } = await db.transaction().execute(async (tx) => {
    const user = await addUser(tx, { email, email_confirmed_at: null, from_mail: 0, auto_link: 1, name, picture: null, password_hash })
    if (!user) throw emailTaken()
    return { user, made: await makeSession(tx, c, user.id) }
  })
  await signIn(c, made)
  return c.json({ user: await showUser(user), session: showSession(made.session, made.session.id) })
}

emailRoutes.post("/sign-up/finish", async (c) => {
  const fields = readFields(c, "token", "password", "name?")
  const { email, token_hash } = await readLink(fields.token, "sign_up")
  needGoodPassword(fields.password, email)
  const name = needName(fields.name)
  await countPassword(token_hash)
  const password_hash = await hashPassword(fields.password)

  const { user, made } = await db.transaction().execute(async (tx) => {
    // The user first: its unique email makes two links for one address wait here, before either holds a link.
    const user = await addUser(tx, { email, email_confirmed_at: now(), from_mail: 1, auto_link: 1, name, picture: null, password_hash })
    if (!user) throw emailTaken()
    await useLink(tx, fields.token, "sign_up")
    await tx.deleteFrom("auth_token").where("purpose", "=", "sign_up").where("email", "=", email).execute()
    return { user, made: await makeSession(tx, c, user.id) }
  })
  await signIn(c, made)
  return c.json({ user: await showUser(user), session: showSession(made.session, made.session.id) })
})

const wrongPassword = () => new Refusal(401, "invalid_credentials", "That email and password don't match.")

/** Throws when the password is wrong. Null when the stored hash changed while this one was being checked. */
async function tryPassword(c: Ctx, email: string | null, password: string) {
  const found = email ? await db.selectFrom("auth_user").selectAll().where("email", "=", email).executeTakeFirst() : undefined
  const verified = found?.password_hash
  if (!(await checkPassword(verified, password)) || !found || !verified) throw wrongPassword()
  const password_hash = isOutdated(verified) ? await hashPassword(password) : verified
  return db.transaction().execute(async (tx) => {
    // Only if the hash is still the one just checked: a reset may have come in between.
    const user = await tx
      .updateTable("auth_user").set({ password_hash, updated_at: now() })
      .where("id", "=", found.id).where("password_hash", "=", verified).returningAll()
      .executeTakeFirst()
    if (!user) return null
    return { user, made: mustProve(user) ? null : await makeSession(tx, c, user.id) }
  })
}

export const confirmFirst = () => new Refusal(403, "confirm_email", "Confirm your email first. We sent you a link.")

/** An account from when confirmation was off. Five mails an hour are enough: the answer stays the same after that. */
export async function askToConfirm(c: Ctx, user: UserRow & { email: string }) {
  try {
    await countAsker(networkOf(addressOf(c)))
  } catch (error) {
    if (error instanceof Refusal) return
    throw error
  }
  mailConfirm(user)
}

emailRoutes.post("/sign-in", async (c) => {
  const { email: typed, password } = readFields(c, "email", "password")
  const email = readEmail(typed)
  const network = networkOf(addressOf(c))
  await countSignIn(network, email)

  // Twice, because another sign-in may store a new hash of the same password in between.
  const done = (await tryPassword(c, email, password)) ?? (await tryPassword(c, email, password))
  if (!done || !email) throw wrongPassword()
  const { user, made } = done
  await forgiveSignIn(network, email)
  if (!made) {
    await askToConfirm(c, { ...user, email })
    throw confirmFirst()
  }
  await signIn(c, made)
  return c.json({ user: await showUser(user), session: showSession(made.session, made.session.id) })
})

emailRoutes.post("/reset-password", async (c) => {
  needMail()
  const fields = readFields(c, "email")
  const email = needEmail(fields.email)
  await countAsker(networkOf(addressOf(c)))
  mailReset(email)
  return c.json({ ok: true })
})

emailRoutes.post("/reset-password/finish", async (c) => {
  const { token, password } = readFields(c, "token", "password")
  const link = await readLink(token, "reset_password")
  needGoodPassword(password, link.email)
  await countPassword(link.token_hash)
  const password_hash = await hashPassword(password)

  const { linked, unlinked } = await db.transaction().execute(async (tx) => {
    // The address must still be the account's: a link to an old inbox opens nothing. While nobody has shown
    // that inbox, any account that has it will do: whoever took the address may have made a new one meanwhile.
    const user = await tx
      .updateTable("auth_user").set({ password_hash, updated_at: now() })
      .where("email", "=", link.email).where((is) => is.or([is("id", "=", link.user_id), is("from_mail", "=", 0)])).returning(["id", "from_mail"])
      .executeTakeFirst()
    if (!user) throw invalidToken()
    await useLink(tx, token, "reset_password")
    // Nobody has shown this account an inbox yet. Whoever used it before may have been someone else, such as
    // an earlier holder of the address, so their providers go and none links itself again. The one that
    // this browser came in with is this person's own.
    const first = !user.from_mail
    const own = first ? ((await cameWith(tx, c, user.id)) ?? "") : ""
    const unlinked = first ? await tx.deleteFrom("auth_identity").where("user_id", "=", user.id).where("provider", "!=", own).returning("provider").execute() : []
    if (first) await tx.updateTable("auth_user").set({ email_confirmed_at: now(), from_mail: 1, ...(unlinked.length && { auto_link: 0 }) }).where("id", "=", user.id).execute()
    await endEverything(tx, user.id)
    // Not the links to an address the account has left: they are for whoever has that inbox.
    await tx.deleteFrom("auth_token").where("user_id", "=", user.id).where("email", "=", link.email).execute()
    return { unlinked, linked: await tx.selectFrom("auth_identity").select("provider").where("user_id", "=", user.id).orderBy("provider").execute() }
  })
  await forgiveReset(networkOf(addressOf(c)), link.email)
  const gone = unlinked.map((one) => nameOf(one.provider)).sort().join(" and ")
  mailNotice(
    { email: link.email, email_confirmed_at: now() },
    gone ? `Your password was changed, and ${gone} unlinked.` : "Your password was changed.",
    "reset",
    linked.map((one) => nameOf(one.provider)),
  )
  return c.json({ ok: true })
})

emailRoutes.post("/link", async (c) => {
  const { token } = readFields(c, "token")
  const { purpose, email } = await readLink(token)
  return c.json({ purpose, email })
})
