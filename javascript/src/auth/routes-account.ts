// What someone who is signed in can see and change.
import { Hono } from "hono"
import { PASSWORD, setPassword } from "./accounts"
import { db, isTaken, now } from "./db"
import { type Env, Refusal, addressOf, networkOf, readFields } from "./http"
import { countAsker, countChange, countPassword } from "./limits"
import { invalidToken, readLink, useLink } from "./links"
import { mailChangeEmail, mailNotice } from "./mail"
import { leaveAll } from "./organizations"
import { hashPassword } from "./password"
import { askToConfirm, confirmFirst, emailTaken, needMail } from "./routes-email"
import {
  answerSignedIn, changeToken, clearSession, currentUser, endEverything, holdUser, makeSession, mustProve, mustShowInbox, needFreshUser, needUser, newToken, sendSession, showSession, showUser, signOut,
} from "./sessions"
import { nameOf, opens } from "./providers"
import { settings } from "./settings"
import { needEmail, needGoodPassword } from "./words"

export const accountRoutes = new Hono<Env>()

const notFound = () => new Refusal(404, "not_found", "There is nothing here.")

accountRoutes.get("/", async (c) => {
  const current = await currentUser(c)
  if (!current) return c.json({ user: null, session: null })
  return c.json({ user: await showUser(current.user), session: showSession(current.session, current.session.id) })
})

accountRoutes.post("/sign-out", async (c) => {
  await signOut(c)
  return c.json({ ok: true })
})

accountRoutes.get("/sessions", async (c) => {
  const { user, session } = await needUser(c)
  const sessions = await db
    .selectFrom("auth_session").selectAll()
    .where("user_id", "=", user.id).where("expires_at", ">", now())
    .orderBy("created_at", "desc").orderBy("id")
    .execute()
  return c.json({ sessions: sessions.map((one) => showSession(one, session.id)) })
})

accountRoutes.delete("/sessions", async (c) => {
  const current = await needUser(c)
  await db.transaction().execute(async (tx) => {
    const { id } = await holdUser(tx, current)
    await tx.deleteFrom("auth_session").where("user_id", "=", id).execute()
    // A code on its way to an app is a session a moment from now.
    await tx.deleteFrom("auth_token").where("user_id", "=", id).where("purpose", "=", "app_sign_in").execute()
  })
  clearSession(c)
  return c.json({ ok: true })
})

accountRoutes.delete("/sessions/:id", async (c) => {
  const current = await needUser(c)
  const id = c.req.param("id")
  if (!/^[a-z0-9]{1,64}$/.test(id)) throw notFound()
  await db.transaction().execute(async (tx) => {
    const user = await holdUser(tx, current)
    const ended = await tx.deleteFrom("auth_session").where("id", "=", id).where("user_id", "=", user.id).returning("id").executeTakeFirst()
    if (!ended) throw notFound()
  })
  if (id === current.session.id) clearSession(c)
  return c.json({ ok: true })
})

accountRoutes.post("/password", async (c) => {
  const { password } = readFields(c, "password")
  const current = await needFreshUser(c)
  const { email } = current.user
  if (!email) throw new Refusal(409, "no_email", "Add an email first. A password needs one to go with it.")
  if (mustProve(current.user) || mustShowInbox(current.user)) {
    needMail()
    // The link in that mail chooses the password.
    await askToConfirm(c, current.user)
    throw confirmFirst()
  }
  needGoodPassword(password, email)
  await countPassword(current.user.id)
  const password_hash = await hashPassword(password)

  const { user, made } = await db.transaction().execute(async (tx) => {
    const user = await holdUser(tx, current)
    await setPassword(tx, user.id, password_hash)
    await endEverything(tx, user.id)
    return { user, made: await makeSession(tx, c, user.id, current.session.provider) }
  })
  mailNotice(user, "Your password was changed.", "reset")
  return answerSignedIn(c, user, made)
})

accountRoutes.post("/email", async (c) => {
  needMail()
  const fields = readFields(c, "email")
  const current = await needFreshUser(c)
  const { user } = current
  if (mustShowInbox(user)) {
    await askToConfirm(c, user)
    throw confirmFirst()
  }
  const email = needEmail(fields.email)
  await countAsker(networkOf(addressOf(c)))
  await countChange(user.id, email)
  mailChangeEmail(email, current)
  return c.json({ ok: true })
})

accountRoutes.post("/email/finish", async (c) => {
  const { token } = readFields(c, "token")
  const current = await needUser(c)
  const link = await readLink(token, "change_email")
  // Someone else's link stays good for its owner.
  if (link.user_id !== current.user.id) throw invalidToken()

  const { old, user, made } = await db
    .transaction()
    .execute(async (tx) => {
      const old = await holdUser(tx, current)
      await useLink(tx, token, "change_email")
      const user = await tx
        .updateTable("auth_user")
        .set({ email: link.email, email_confirmed_at: now(), from_mail: 1 })
        .where("id", "=", old.id).returningAll()
        .executeTakeFirstOrThrow()
      await endEverything(tx, user.id)
      return { old, user, made: await makeSession(tx, c, user.id, current.session.provider) }
    })
    .catch((error) => {
      throw isTaken(error) ? emailTaken() : error
    })
  mailNotice(old, "The email address of your account was changed.", "contact")
  return answerSignedIn(c, user, made)
})

accountRoutes.delete("/user", async (c) => {
  const current = await needFreshUser(c)
  const user = await db.transaction().execute(async (tx) => {
    const user = await holdUser(tx, current)
    if (settings.organizations) await leaveAll(tx, user.id)
    await tx.deleteFrom("auth_user").where("id", "=", user.id).execute()
    return user
  })
  clearSession(c)
  mailNotice(user, "Your account was deleted.", "contact")
  return c.json({ ok: true })
})

accountRoutes.delete("/providers/:provider", async (c) => {
  const provider = c.req.param("provider")
  const current = await needFreshUser(c)
  const { user, changed } = await db.transaction().execute(async (tx) => {
    const user = await holdUser(tx, current)
    const linked = await tx.selectFrom("auth_account").select(["provider", "provider_user_id"]).where("user_id", "=", user.id).execute()
    if (provider === PASSWORD || !linked.some((one) => one.provider === provider)) throw notFound()
    const others = linked.some((one) => one.provider === PASSWORD || (one.provider !== provider && opens(one.provider, one.provider_user_id)))
    // A code is a way in too, once the person has shown that they have the inbox.
    if (!others && !(settings.codeKey && user.from_mail))
      throw new Refusal(409, "last_way_in", "This is your only way to sign in. Set a password first.")
    await tx.deleteFrom("auth_account").where("user_id", "=", user.id).where("provider", "=", provider).execute()
    await tx.updateTable("auth_session").set({ provider: null }).where("user_id", "=", user.id).where("provider", "=", provider).execute()
    // Whoever linked it may be signed in too, even with a copy of this cookie, and would link it again. Or
    // it would link itself.
    await tx.updateTable("auth_user").set({ auto_link: 0 }).where("id", "=", user.id).execute()
    await endEverything(tx, user.id, current.session.id)
    return { user, changed: await changeToken(tx, current.session.id) }
  })
  sendSession(c, changed.token, changed.session)
  mailNotice(user, `${nameOf(provider)} was unlinked from your account.`, "reset")
  return c.json({ ok: true, ...newToken(c, changed) })
})
