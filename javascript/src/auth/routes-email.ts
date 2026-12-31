// Signing up, signing in, resetting: everything that starts from an email address.
import { Hono } from "hono"
import { db, now } from "./db"
import { type Ctx, type Env, Refusal, addressOf, networkOf, readFields } from "./http"
import { countMail, countSignIn, forgiveReset, forgiveSignIn } from "./limits"
import { invalidToken, readLink, useLink } from "./links"
import { mailNotice, mailReset, mailSignUp } from "./mail"
import { checkPassword, hashPassword, isOutdated } from "./password"
import { newId } from "./secrets"
import { clearSession, endEverything, makeSession, showSession, showUser, signIn } from "./sessions"
import { mailIsOn } from "./settings"
import { needEmail, needGoodPassword, needName, readEmail } from "./words"

export const emailRoutes = new Hono<Env>()

export const emailTaken = () => new Refusal(409, "email_taken", "That email already has an account.")
export function needMail() {
  if (!mailIsOn) throw new Refusal(404, "method_off", "Email is not set up here.")
}

emailRoutes.post("/sign-up", async (c) => {
  needMail()
  const fields = readFields(c, "email")
  const email = needEmail(fields.email)
  await countMail(networkOf(addressOf(c)), "sign_up", email)
  mailSignUp(email)
  return c.json({ ok: true })
})

emailRoutes.post("/sign-up/finish", async (c) => {
  const fields = readFields(c, "token", "password", "name?")
  const { email } = await readLink(fields.token, "sign_up")
  needGoodPassword(fields.password, email)
  const name = needName(fields.name)
  const password_hash = await hashPassword(fields.password)

  const { user, made } = await db.transaction().execute(async (tx) => {
    // The user first: its unique email makes two links for one address wait here, before either holds a link.
    const time = now()
    const user = await tx
      .insertInto("auth_user")
      .values({ id: newId(), email, name, password_hash, created_at: time, updated_at: time })
      .onConflict((clash) => clash.column("email").doNothing())
      .returningAll()
      .executeTakeFirst()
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
    return user ? { user, made: await makeSession(tx, c, user.id) } : null
  })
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
  await signIn(c, made)
  return c.json({ user: await showUser(user), session: showSession(made.session, made.session.id) })
})

emailRoutes.post("/reset-password", async (c) => {
  needMail()
  const fields = readFields(c, "email")
  const email = needEmail(fields.email)
  await countMail(networkOf(addressOf(c)), "reset_password", email)
  mailReset(email)
  return c.json({ ok: true })
})

emailRoutes.post("/reset-password/finish", async (c) => {
  const { token, password } = readFields(c, "token", "password")
  const link = await readLink(token, "reset_password")
  needGoodPassword(password, link.email)
  const password_hash = await hashPassword(password)

  await db.transaction().execute(async (tx) => {
    // The address must still be the account's: a link to an old inbox opens nothing.
    const user = await tx
      .updateTable("auth_user").set({ password_hash, updated_at: now() })
      .where("id", "=", link.user_id).where("email", "=", link.email).returning("id")
      .executeTakeFirst()
    if (!user) throw invalidToken()
    await useLink(tx, token, "reset_password")
    await endEverything(tx, user.id)
  })
  await forgiveReset(networkOf(addressOf(c)), link.email)
  mailNotice(link.email, "Your password was changed.", "reset")
  clearSession(c)
  return c.json({ ok: true })
})

emailRoutes.post("/link", async (c) => {
  const { token } = readFields(c, "token")
  const { purpose, email } = await readLink(token)
  return c.json({ purpose, email })
})
