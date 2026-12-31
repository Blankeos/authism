import { setTimeout as sleep } from "node:timers/promises"
import nodemailer from "nodemailer"
import { type UserRow, db } from "./db"
import * as accountExists from "./emails/account-exists"
import * as changeEmail from "./emails/change-email"
import * as confirmEmail from "./emails/confirm-email"
import * as invitation from "./emails/invitation"
import * as notice from "./emails/notice"
import * as resetPassword from "./emails/reset-password"
import * as signInCode from "./emails/sign-in-code"
import * as signUp from "./emails/sign-up"
import { Refusal, afterAnswering } from "./http"
import { hasRoom } from "./limits"
import { makeCountedLink, makeLink } from "./links"
import { type Current, holdUser } from "./sessions"
import { mailIsOn, settings } from "./settings"

const { smtp, url } = settings
const connect = (smtp: NonNullable<typeof settings.smtp>, maxConnections: number, maxMessages: number) => nodemailer.createTransport({
  pool: true,
  maxConnections,
  maxMessages,
  maxRequeues: 0, // `send` decides that.
  host: smtp.host,
  port: smtp.port,
  secure: smtp.tls === "tls",
  requireTLS: smtp.tls === "starttls",
  ignoreTLS: smtp.tls === "none",
  auth: smtp.user ?? undefined,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
  disableFileAccess: true,
  disableUrlAccess: true,
})
// Five connections at most: mail servers turn away someone who opens many at once. Four are used again and
// again. The fifth is new for each mail: some servers want that after a number of mails, and say "not now".
const transport = smtp && connect(smtp, 4, Infinity)
const newConnection = smtp && connect(smtp, 1, 1)
/** It broke, or went silent. One that waited for work may have been closed without a word. */
const BROKEN = ["ECONNECTION", "ESOCKET", "ETIMEDOUT"]

type Template<P> = { default: (props: P) => string; subject: (props: P) => string; text: (props: P) => string }

async function send<P>(to: string, template: Template<P>, props: P) {
  const mail = { to, subject: template.subject(props), text: template.text(props), html: template.default(props) }
  if (!transport || !newConnection) return console.log(`\n--- mail to ${to}: ${mail.subject}\n${mail.text}\n---\n`)
  for (const [connection, pause, last] of [[transport, 0], [newConnection, 0], [newConnection, 1000], [newConnection, 3000, true]] as const) {
    await sleep(pause)
    try {
      return void (await connection.sendMail({ from: smtp.from, ...mail }))
    } catch (error) {
      const { code, responseCode = 0 } = error as { code?: string; responseCode?: number }
      if (!last && responseCode >= 400 && responseCode < 500) continue
      // At worst it comes twice.
      if (connection === transport && !responseCode && BROKEN.includes(code ?? "")) continue
      // Its own words often repeat the address, so only the codes go into the log.
      throw new Error(`the mail server: ${[code, responseCode].filter(Boolean).join(" ")}`)
    }
  }
}

const link = (page: string, token: string) => `${url}${page}#token=${token}`

const findUser = (email: string) => db.selectFrom("auth_user").selectAll().where("email", "=", email).executeTakeFirst()

/** To an address that has an account: it says so, or helps its owner to take it back when nobody has proven it. */
async function sendTaken(user: UserRow, email: string) {
  if (!user.email_confirmed_at) return sendConfirm({ id: user.id, email })
  if (await hasRoom("account_exists", email)) await send(email, accountExists, { url: `${url}/sign-in` })
}

type Proving = { id: string; email: string }

// The answer goes out before anyone looks the address up, so it can't tell whether there is an account.

export const mailSignUp = (email: string) =>
  afterAnswering("the sign-up mail was not sent", async () => {
    const user = await findUser(email)
    if (user) return sendTaken(user, email)
    const token = await makeCountedLink("sign_up", email, null)
    if (token) await send(email, signUp, { url: link("/sign-up/finish", token) })
  })

export const mailReset = (email: string) =>
  afterAnswering("the reset mail was not sent", async () => {
    const user = await findUser(email)
    const token = user && (await makeCountedLink("reset_password", email, user.id))
    if (token) await send(email, resetPassword, { url: link("/reset-password/finish", token) })
  })

export const mailChangeEmail = (email: string, current: Current) =>
  afterAnswering("the change-email mail was not sent", async () => {
    const user = await findUser(email)
    if (user) return sendTaken(user, email)
    // A reset may have ended this session since the answer. A link made now would outlive it.
    const token = await db
      .transaction()
      .execute(async (tx) => makeLink("change_email", email, (await holdUser(tx, current)).id, tx))
      .catch((error) => {
        if (error instanceof Refusal) return null
        throw error
      })
    if (token) await send(email, changeEmail, { url: link("/change-email/finish", token) })
  })

/**
 * For an account whose address nobody proved. The link is a reset: whoever holds the inbox chooses the
 * password, and whoever made the account with someone else's address is out.
 */
async function sendConfirm({ id, email }: Proving) {
  const token = await makeCountedLink("reset_password", email, id)
  if (token) await send(email, confirmEmail, { url: link("/reset-password/finish", token) })
}

export const mailCode = (email: string, code: string) => afterAnswering("the code was not sent", () => send(email, signInCode, { code }))

export const mailConfirm = (user: Proving) => afterAnswering("the confirm mail was not sent", () => sendConfirm(user))

export const mailInvitation = (email: string, token: string) =>
  afterAnswering("the invitation was not sent", () => send(email, invitation, { url: link("/invitation", token) }))

/** Tells the owner what changed, in case it wasn't them. */
export const mailNotice = (user: Pick<UserRow, "email" | "email_confirmed_at">, what: string, advice: notice.Props["advice"], linked: string[] = []) =>
  afterAnswering("a notice was not sent", async () => {
    // An unproven address may be a stranger's.
    if (mailIsOn && user.email && user.email_confirmed_at) await send(user.email, notice, { what, advice, linked, app: url })
  })
