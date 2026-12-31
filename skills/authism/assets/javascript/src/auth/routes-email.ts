// Signing up, signing in, resetting: everything that starts from an email address.
import { Hono } from "hono"
import { PASSWORD, findPassword, setPassword, wayName, waysOf } from "./accounts"
import { CODE_LIVES, invalidCode, makeCode, readCode, useCode } from "./codes"
import { type UserRow, db, now } from "./db"
import { type Ctx, type Env, Refusal, addressOf, networkOf, readFields } from "./http"
import { countAsker, countCode, countPassword, countSignIn, countSignUp, countTry, forgiveCode, forgiveReset, forgiveSignIn } from "./limits"
import { invalidToken, readLink, useLink } from "./links"
import { mailCode, mailConfirm, mailNotice, mailReset, mailSignUp } from "./mail"
import { checkPassword, hashPassword, isOutdated } from "./password"
import { nameOf } from "./providers"
import {
  addUser, clearCoder, endEverything, isUnproven, makeSession, mustProve, readCoder, sendCoder, showSession, showUser, signIn, takeBack,
} from "./sessions"
import { mailIsOn, mustConfirm, settings } from "./settings"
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
    const user = await addUser(tx, { email, email_confirmed_at: null, from_mail: 0, auto_link: 1, name, picture: null })
    if (!user) throw emailTaken()
    await setPassword(tx, user.id, password_hash)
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
    const user = await addUser(tx, { email, email_confirmed_at: now(), from_mail: 1, auto_link: 1, name, picture: null })
    if (!user) throw emailTaken()
    await useLink(tx, fields.token, "sign_up")
    await tx.deleteFrom("auth_token").where("purpose", "=", "sign_up").where("email", "=", email).execute()
    await setPassword(tx, user.id, password_hash)
    return { user, made: await makeSession(tx, c, user.id) }
  })
  await signIn(c, made)
  return c.json({ user: await showUser(user), session: showSession(made.session, made.session.id) })
})

const wrongPassword = () => new Refusal(401, "invalid_credentials", "That email and password don't match.")

/** Throws when the password is wrong. Null when the stored hash changed while this one was being checked. */
async function tryPassword(c: Ctx, email: string | null, password: string) {
  const found = email ? await findPassword(email) : undefined
  const verified = found?.password_hash
  if (!(await checkPassword(verified, password)) || !found || !verified) throw wrongPassword()
  const password_hash = isOutdated(verified) ? await hashPassword(password) : verified
  return db.transaction().execute(async (tx) => {
    const user = await tx.updateTable("auth_user").set({ updated_at: now() }).where("id", "=", found.user_id).returningAll().executeTakeFirst()
    // Only if the hash is still the one just checked: a reset may have come in between.
    const same = await tx
      .updateTable("auth_account").set({ password_hash })
      .where("user_id", "=", found.user_id).where("provider", "=", PASSWORD).where("password_hash", "=", verified).returning("user_id")
      .executeTakeFirst()
    if (!user || !same) return null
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

export function needCodes() {
  if (!settings.codeKey) throw new Refusal(404, "method_off", "Signing in with a code is not set up here.")
}

emailRoutes.post("/sign-in/code", async (c) => {
  needCodes()
  const email = needEmail(readFields(c, "email").email)
  const network = networkOf(addressOf(c))
  await countAsker(network)
  await countCode(network, email)
  // Nobody looks up whether there is an account: everyone gets the same code and the same answer.
  const { browser, code } = await makeCode(email)
  sendCoder(c, browser, CODE_LIVES)
  mailCode(email, code)
  return c.json({ ok: true })
})

/** Null when somebody else made the account at the same moment. */
async function comeInWithCode(c: Ctx, { token_hash, email }: { token_hash: string; email: string }) {
  return db.transaction().execute(async (tx) => {
    // The user first, as when finishing a sign-up. An account that is not there yet is made: this is its inbox.
    const known = await tx.updateTable("auth_user").set({ updated_at: now() }).where("email", "=", email).returningAll().executeTakeFirst()
    const user = known ?? (await addUser(tx, { email, email_confirmed_at: now(), from_mail: 1, auto_link: 1, name: null, picture: null }))
    if (!user) return null
    await useCode(tx, token_hash)
    if (!known) await tx.deleteFrom("auth_token").where("purpose", "=", "sign_up").where("email", "=", email).execute()
    // Someone typed this address and nobody proved it, until now. Their password must not stay.
    const first = isUnproven(user)
    const gone = first ? await takeBack(tx, c, user.id) : []
    if (first) await endEverything(tx, user.id)
    // A provider may prove an address as well as its inbox does, so what it opened stays. The owner hears of it.
    const others = first || user.from_mail ? [] : await waysOf(tx, user.id)
    const proven = await tx.selectFrom("auth_user").selectAll().where("id", "=", user.id).executeTakeFirstOrThrow()
    return { user: proven, gone, others, made: await makeSession(tx, c, user.id) }
  })
}

emailRoutes.post("/sign-in/code/finish", async (c) => {
  needCodes()
  const { code } = readFields(c, "code")
  const browser = readCoder(c)
  const network = networkOf(addressOf(c))
  if (!browser || !(await countTry(network, browser))) throw invalidCode()
  const sent = await readCode(browser, code)
  const done = (await comeInWithCode(c, sent)) ?? (await comeInWithCode(c, sent))
  if (!done) throw invalidCode()
  const { user, gone, others, made } = done
  await forgiveCode(network, sent.email)
  await signIn(c, made)
  clearCoder(c)
  if (gone.length) mailNotice(user, `Your email was confirmed, and ${gone.map((name) => (name === PASSWORD ? "the old password" : nameOf(name))).join(" and ")} taken out.`, "reset")
  if (others.length) mailNotice(user, "Someone signed in with a code sent to this address.", "reset", others.map(wayName))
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
      .updateTable("auth_user").set({ updated_at: now() })
      .where("email", "=", link.email).where((is) => is.or([is("id", "=", link.user_id), is("from_mail", "=", 0)])).returning(["id", "from_mail"])
      .executeTakeFirst()
    if (!user) throw invalidToken()
    await useLink(tx, token, "reset_password")
    const gone = user.from_mail ? [] : await takeBack(tx, c, user.id)
    const linked = (await waysOf(tx, user.id)).filter((name) => name !== PASSWORD)
    await setPassword(tx, user.id, password_hash)
    await endEverything(tx, user.id)
    // Codes to this address too. Not the links to an address the account has left: they are for whoever has that inbox.
    await tx.deleteFrom("auth_token").where("email", "=", link.email).where((is) => is.or([is("user_id", "=", user.id), is("purpose", "=", "sign_in")])).execute()
    return { unlinked: gone.filter((name) => name !== PASSWORD), linked }
  })
  await forgiveReset(networkOf(addressOf(c)), link.email)
  const gone = unlinked.map(nameOf).join(" and ")
  mailNotice(
    { email: link.email, email_confirmed_at: now() },
    gone ? `Your password was changed, and ${gone} unlinked.` : "Your password was changed.",
    "reset",
    linked.map(nameOf),
  )
  return c.json({ ok: true })
})

emailRoutes.post("/link", async (c) => {
  const { token } = readFields(c, "token")
  const { purpose, email } = await readLink(token)
  return c.json({ purpose, email })
})
