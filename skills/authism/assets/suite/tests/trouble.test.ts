import { expect, test } from "bun:test"
import { OTHER_PASSWORD, newEmail, onlyRunning, startApp } from "../lib/harness"
import { MailServer } from "../lib/mail"

const app = await startApp()

test("trouble after the work is done is logged, not answered", async () => {
  const { email } = await app.member()
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  await app.browser().signIn(email, "not the right password")
  await app.failing("DELETE", "auth_limit", async () => {
    expect((await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(200)
  })
})

test("a mail server that says no is in the log, but not whom it said no to", async () => {
  const { email } = await app.member()
  app.mail.unknown = email
  const before = app.output.length
  await app.browser().post("/auth/reset-password", { email })
  for (let i = 0; i < 200 && app.output.length === before; i++) await Bun.sleep(20)
  app.mail.unknown = ""
  expect(app.output.slice(before)).toContain("550")
  expect(app.output).not.toContain(email)
})

test("many mails at once wait their turn: the mail server takes only a few connections", async () => {
  const emails = Array.from({ length: 40 }, () => newEmail("many"))
  Object.assign(app.mail, { most: 5, delay: 30 })
  await Promise.all(emails.map((email) => app.browser().post("/auth/sign-up", { email })))
  for (const email of emails) await app.mail.wait(email)
  Object.assign(app.mail, { most: Infinity, delay: 0 })
})

test("a mail server that takes only a few mails per connection gets the others on a new one", async () => {
  for (const full of ["421 too many mails on this connection", "452 too many mails on this connection"]) {
    Object.assign(app.mail, { each: 2, full })
    // One after another, so that a connection is used again.
    for (let i = 0; i < 7; i++) await app.link(app.browser(), "/auth/sign-up", newEmail("few"))
  }
  app.mail.each = Infinity
})

test.skipIf(onlyRunning)("a mail server may be an IPv6 address, written as in a web address", async () => {
  const mail = await new MailServer().start(0, "::1")
  const fresh = await startApp({ SMTP_HOST: "[::1]", SMTP_PORT: String(mail.port) })
  const email = newEmail("six")
  await fresh.browser().post("/auth/sign-up", { email })
  await mail.wait(email).finally(() => mail.stop())
})

test("whoever hangs up leaves nothing half done", async () => {
  for (let wait = 0; wait < 60; wait += 5) {
    const { email, id } = await app.member()
    const { token } = await app.link(app.browser(), "/auth/reset-password", email)
    const line = new AbortController()
    const asked = fetch(`${app.base}/auth/reset-password/finish`, {
      method: "POST", signal: line.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ token, password: OTHER_PASSWORD }),
    }).catch(() => {})
    await Bun.sleep(wait)
    line.abort()
    await asked
    await Bun.sleep(300)
    const [links, sessions] = [await app.db`SELECT purpose FROM auth_token WHERE user_id = ${id}`, await app.sessions(id)]
    const changed = (await app.browser().signIn(email, OTHER_PASSWORD)).status === 200
    expect([wait, links.length, sessions.length]).toEqual(changed ? [wait, 0, 0] : [wait, 1, 1])
  }
})

test.skipIf(onlyRunning)("an issuer that says nothing keeps nobody longer than the first, and is asked again", async () => {
  const fresh = await startApp()
  fresh.providers.silent = true
  const started = Date.now()
  const tries = Array.from({ length: 5 }, async (_, i) => {
    await Bun.sleep(i * 100)
    return (await fresh.browser().leave("oidc")).url
  })
  // Everyone else goes on meanwhile.
  expect((await fresh.browser().leave("google")).url).toContain("/o/oauth2/")
  for (const answer of await Promise.all(tries)) expect(answer).toEndWith("/sign-in?error=sign_in_failed")
  expect(Date.now() - started).toBeLessThan(15_000)
  fresh.providers.silent = false
  const before = fresh.providers.discoveries
  for (let i = 0; i < 3; i++) expect((await fresh.browser().leave("oidc")).url).toContain("/authorize")
  expect(fresh.providers.discoveries).toBe(before + 1)
})

test.skipIf(onlyRunning)("a server that is told to stop sends its last mails first", async () => {
  const fresh = await startApp()
  const emails = Array.from({ length: 10 }, () => newEmail("last"))
  fresh.mail.delay = 100
  expect((await Promise.all(emails.map((email) => fresh.browser().post("/auth/sign-up", { email })))).map((a) => a.status)).toEqual(emails.map(() => 200))
  const started = Date.now()
  await fresh.leave()
  expect(Date.now() - started).toBeLessThan(15_000)
  for (const email of emails) await fresh.mail.wait(email)
})
