import nodemailer from "nodemailer"
import { db } from "./db"
import * as accountExists from "./emails/account-exists"
import * as changeEmail from "./emails/change-email"
import * as notice from "./emails/notice"
import * as resetPassword from "./emails/reset-password"
import * as signUp from "./emails/sign-up"
import { afterAnswering } from "./http"
import { makeLink } from "./links"
import { settings } from "./settings"

const { smtp, url } = settings
const transport = smtp && nodemailer.createTransport({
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

type Template<P> = { default: (props: P) => string; subject: (props: P) => string; text: (props: P) => string }

async function send<P>(to: string, template: Template<P>, props: P) {
  const mail = { to, subject: template.subject(props), text: template.text(props), html: template.default(props) }
  if (transport) await transport.sendMail({ from: smtp.from, ...mail })
  else console.log(`\n--- mail to ${to}: ${mail.subject}\n${mail.text}\n---\n`)
}

const link = (page: string, token: string) => `${url}${page}#token=${token}`

const findUser = (email: string) => db.selectFrom("auth_user").select(["id", "email"]).where("email", "=", email).executeTakeFirst()

// The answer goes out before anyone looks the address up, so it can't tell whether there is an account.

export const mailSignUp = (email: string) =>
  afterAnswering("the sign-up mail was not sent", async () => {
    if (await findUser(email)) return send(email, accountExists, { url: `${url}/sign-in` })
    await send(email, signUp, { url: link("/sign-up/finish", await makeLink("sign_up", email, null)) })
  })

export const mailReset = (email: string) =>
  afterAnswering("the reset mail was not sent", async () => {
    const user = await findUser(email)
    if (user) await send(email, resetPassword, { url: link("/reset-password/finish", await makeLink("reset_password", email, user.id)) })
  })

export const mailChangeEmail = (email: string, userId: string) =>
  afterAnswering("the change-email mail was not sent", async () => {
    if (await findUser(email)) return send(email, accountExists, { url: `${url}/sign-in` })
    await send(email, changeEmail, { url: link("/change-email/finish", await makeLink("change_email", email, userId)) })
  })

/** Tells the owner what changed, in case it wasn't them. */
export const mailNotice = (email: string, what: string, advice: notice.Props["advice"]) =>
  afterAnswering("a notice was not sent", async () => {
    if (transport || !settings.https) await send(email, notice, { what, advice, app: url })
  })
