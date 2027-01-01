import { expect, test } from "../lib/check"
import { OTHER_PASSWORD, newEmail, newId, onlyRunning, startApp } from "../lib/harness"
import { ANY, need } from "../lib/providers"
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
  const browser = app.browser()
  await browser.signIn(email, OTHER_PASSWORD)
  await app.failing("DELETE", "auth_session", async () => {
    expect((await browser.signIn(email, OTHER_PASSWORD)).status).toBe(200)
  })
})

test.skipIf(onlyRunning)("a log that nobody reads any more ends nothing", async () => {
  const fresh = await startApp()
  await fresh.deafen()
  await fresh.providers.gone(async () => {
    for (let i = 0; i < 3; i++) expect((await fresh.browser().leave("oidc")).url).toEndWith("?error=sign_in_failed")
  })
  expect(await fresh.browser().user()).toBeNull()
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
  const emails = Array.from({ length: 250 }, () => newEmail("many"))
  Object.assign(app.mail, { most: 5, delay: 10 })
  // Fifty at a time: more connections at once than that are the system's own trouble.
  for (let i = 0; i < emails.length; i += 50) await Promise.all(emails.slice(i, i + 50).map((email) => app.browser().post("/auth/sign-up", { email })))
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

test("a connection that the mail server closed without a word loses no mail", async () => {
  try {
    for (const silent of ["at first", "at last"] as const) {
      Object.assign(app.mail, { each: 1, silent })
      for (let i = 0; i < 4; i++) await app.link(app.browser(), "/auth/sign-up", newEmail("silent"))
    }
  } finally {
    Object.assign(app.mail, { each: Infinity, silent: undefined })
  }
})

test("a mail server that is too busy for a moment gets the mail a moment later", async () => {
  // A server that has just started has no connection yet, so none can be reused.
  const email = newEmail("busy")
  const fresh = onlyRunning ? app : await startApp()
  fresh.mail.most = 0
  setTimeout(() => (fresh.mail.most = Infinity), 600)
  await fresh.browser().post("/auth/sign-up", { email })
  await fresh.mail.wait(email)
  expect(await fresh.mail.none(email, fresh.mail.mails.length)).toBe(true)
})

test.skipIf(onlyRunning)("a mail server may be an IPv6 address, written as in a web address", async () => {
  const mail = await new MailServer().start(0, "::1")
  const fresh = await startApp({ SMTP_HOST: "[::1]", SMTP_PORT: String(mail.port) })
  const email = newEmail("six")
  await fresh.browser().post("/auth/sign-up", { email })
  await mail.wait(email).finally(() => mail.stop())
})

test("whoever hangs up leaves nothing half done", async () => {
  const hashOf = async (id: string) => (await app.db`SELECT password_hash FROM auth_account WHERE user_id = ${id}`)[0].password_hash
  const all = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const { email, id } = await app.member()
    const { token } = await app.link(app.browser(), "/auth/reset-password", email)
    return { wait: i * 5, id, token, hash: await hashOf(id) }
  }))
  for (const { wait, token } of all) {
    const line = new AbortController()
    const asked = fetch(`${app.base}/auth/reset-password/finish`, {
      method: "POST", signal: line.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ token, password: OTHER_PASSWORD }),
    }).catch(() => {})
    await Bun.sleep(wait)
    line.abort()
    await asked
  }
  // Each is all there or not at all, as soon as the last one is through and from then on.
  const halves = async () => {
    const found = []
    for (const { wait, id, hash } of all) {
      const [links, sessions] = [await app.db`SELECT purpose FROM auth_token WHERE user_id = ${id}`, await app.sessions(id)]
      const state = `${(await hashOf(id)) !== hash ? "changed" : "as it was"}: ${links.length} link, ${sessions.length} session`
      if (state !== "changed: 0 link, 0 session" && state !== "as it was: 1 link, 1 session") found.push([wait, state])
    }
    return found
  }
  for (const deadline = Date.now() + 5000; Date.now() < deadline && (await halves()).length; ) await Bun.sleep(100)
  await Bun.sleep(500)
  expect(await halves()).toEqual([])
})

test.skipIf(onlyRunning)("an issuer that says nothing keeps nobody longer than the first, and is asked again", async () => {
  need("oidc")
  need("google")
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
  expect(fresh.providers.discoveries).toBe(1)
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

test("someone else writing to the database at that moment is no trouble", async () => {
  need(ANY)
  let writing = true
  const writer = (async () => {
    for (let i = 0; writing; i++) {
      await app.db`INSERT INTO auth_limit (key, count, resets_at) VALUES (${`busy:${i}`}, 1, 1)`
      await Bun.sleep(1)
    }
  })()
  const ends = new Set<string | null>()
  for (let i = 0; i < 10; i++)
    for (const answer of await Promise.all(Array.from({ length: 15 }, () => app.through(app.browser(), ANY, { id: newId(), email: newEmail() })))) ends.add(answer.headers.get("location"))
  writing = false
  await writer
  expect([...ends]).toEqual([`${app.origin}/`])
})
