import { expect, test } from "../lib/check"
import { OTHER_PASSWORD, PASSWORD, linkIn, newEmail, newId, startApp } from "../lib/harness"
import { ANY, PROVIDERS, called } from "../lib/providers"

const app = await startApp()

test("big changes need a fresh sign-in", async () => {
  const { browser, email, id } = await app.member()
  await app.age(id, 11 * 60)
  for (const [method, path, json] of [
    ["POST", "/auth/password", { password: OTHER_PASSWORD }], ["POST", "/auth/email", { email: newEmail() }],
    ["DELETE", "/auth/user"],
    ...(ANY in PROVIDERS ? [["POST", `/auth/providers/${ANY}`, {}], ["DELETE", `/auth/providers/${ANY}`]] : []),
  ] as [string, string, unknown?][]) {
    const answer = await browser.send(method, path, json === undefined ? {} : { json })
    expect([path, answer.status, answer.body.error.code]).toEqual([path, 403, "sign_in_again"])
  }
  // Using a session does not make it fresh; signing in does.
  await browser.signIn(email)
  expect((await browser.post("/auth/password", { password: OTHER_PASSWORD })).status).toBe(200)
})

test("a new password ends every other session, and every link but a reset", async () => {
  const { browser, email } = await app.member()
  const phone = app.browser()
  await phone.signIn(email)
  const change = await app.link(browser, "/auth/email", newEmail())
  const before = browser.token!
  const since = app.mail.mails.length
  expect((await browser.post("/auth/password", { password: "password12345678" })).body.error.code).toBe("weak_password")
  const done = await browser.post("/auth/password", { password: OTHER_PASSWORD })
  expect(done.body).toMatchObject({ user: { email }, session: { current: true } })
  expect(browser.token).not.toBe(before)
  expect(await browser.user()).not.toBeNull()
  expect(await phone.user()).toBeNull()
  const old = app.browser()
  old.jar.set("auth_session", before)
  expect(await old.user()).toBeNull()
  expect((await browser.post("/auth/email/finish", { token: change.token })).body.error.code).toBe("invalid_token")
  expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(200)
  await app.mail.wait(email, since)
})

test("an email changes only when its owner opens the link from the new inbox", async () => {
  const { browser, email, id } = await app.member({ name: "Visit evil.example now" })
  const phone = app.browser()
  await phone.signIn(email)
  const next = newEmail()
  const reset = await app.link(app.browser(), "/auth/reset-password", email)
  const { page, token } = await app.link(browser, "/auth/email", ` ${next.toUpperCase()}`)
  expect(page).toBe(`${app.origin}/change-email/finish`)
  expect((await browser.user()).email).toBe(email)

  // A mistyped address: the stranger who got the mail cannot take the account.
  const stranger = (await app.member()).browser
  expect((await app.browser().post("/auth/email/finish", { token })).status).toBe(401)
  expect((await stranger.post("/auth/email/finish", { token })).body.error.code).toBe("invalid_token")

  const since = app.mail.mails.length
  const done = await browser.post("/auth/email/finish", { token })
  expect(done.body.user).toMatchObject({ id, email: next })
  expect(await browser.user()).not.toBeNull()
  expect(await phone.user()).toBeNull()
  // A reset from the old address does nothing now, so the notice must not send them there.
  expect((await app.mail.wait(email, since)).text).not.toContain("/reset-password")
  expect((await stranger.post("/auth/reset-password/finish", { token: reset.token, password: OTHER_PASSWORD })).body.error.code).toBe("invalid_token")
  expect((await app.browser().signIn(next)).status).toBe(200)
  expect((await app.browser().signIn(email)).status).toBe(401)
  // What someone typed as their name never travels in mail to an address.
  for (const mail of app.mail.mails) expect(mail.raw).not.toContain("evil.example")
})

test("changing to a taken address says nothing here, and changes nothing", async () => {
  const { email: taken } = await app.member()
  const { browser, email } = await app.member()
  const since = app.mail.mails.length
  expect((await browser.post("/auth/email", { email: taken })).body).toEqual({ ok: true })
  expect(linkIn(await app.mail.wait(taken, since))).toBeNull()

  // Free when asked, taken by the time the link is opened.
  const soon = newEmail()
  const { token } = await app.link(browser, "/auth/email", soon)
  await app.member({ email: soon })
  const answer = await browser.post("/auth/email/finish", { token })
  expect([answer.status, answer.body.error.code]).toEqual([409, "email_taken"])
  expect((await browser.user()).email).toBe(email)
})

test("deleting an account leaves nothing behind", async () => {
  const { browser, email, id } = await app.member()
  if (ANY in PROVIDERS) {
    await app.through(browser, ANY, { id: newId(), email }, { link: true })
    await browser.leave(ANY, { link: true })
    // The notice about that, so that it isn't taken for the last one.
    await app.mail.wait(email, 0, (mail) => mail.text.includes(called(ANY)))
  }
  await app.link(app.browser(), "/auth/reset-password", email)
  const token = browser.token!
  const since = app.mail.mails.length
  expect((await browser.delete("/auth/user")).body).toEqual({ ok: true })
  expect(browser.token).toBeUndefined()
  await app.mail.wait(email, since)
  const old = app.browser()
  old.jar.set("auth_session", token)
  expect(await old.user()).toBeNull()
  expect((await app.browser().signIn(email)).status).toBe(401)
  const left = await app.everything()
  expect(left).not.toContain(id)
})
