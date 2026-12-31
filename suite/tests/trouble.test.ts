import { expect, test } from "bun:test"
import { OTHER_PASSWORD, newEmail, onlyRunning, startApp } from "../lib/harness"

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
    await Bun.sleep(150)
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
    return String(await fresh.browser().post("/auth/oidc/start").catch((error) => error))
  })
  // Everyone else goes on meanwhile.
  expect((await fresh.browser().post("/auth/google/start")).status).toBe(200)
  for (const answer of await Promise.all(tries)) expect(answer).toContain("answered 500")
  expect(Date.now() - started).toBeLessThan(15_000)
  fresh.providers.silent = false
  const before = fresh.providers.discoveries
  for (let i = 0; i < 3; i++) expect((await fresh.browser().post("/auth/oidc/start")).status).toBe(200)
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
