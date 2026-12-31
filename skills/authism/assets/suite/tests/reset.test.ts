import { expect, test } from "bun:test"
import { OTHER_PASSWORD, PASSWORD, newEmail, newId, now, startApp } from "../lib/harness"

const app = await startApp()

test("a reset changes the password and signs everyone out", async () => {
  const { email, browser, id } = await app.member()
  const elsewhere = app.browser()
  const spare = await app.link(elsewhere, "/auth/reset-password", email)
  const { page, token } = await app.link(elsewhere, "/auth/reset-password", email)
  expect(page).toBe(`${app.origin}/reset-password/finish`)
  const [{ expires_at }] = await app.db`SELECT max(expires_at) AS expires_at FROM auth_token WHERE user_id = ${id}`
  expect(Math.abs(Number(expires_at) - now() - 3600)).toBeLessThan(10)

  expect((await elsewhere.post("/auth/reset-password/finish", { token, password: "short" })).body.error.code).toBe("weak_password")
  const since = app.mail.mails.length
  const done = await elsewhere.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
  expect(done.body).toEqual({ ok: true })
  expect(await elsewhere.user()).toBeNull()
  expect(await browser.user()).toBeNull()
  expect((await app.browser().signIn(email, PASSWORD)).status).toBe(401)
  expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(200)
  for (const used of [token, spare.token])
    expect((await elsewhere.post("/auth/reset-password/finish", { token: used, password: PASSWORD })).body.error.code).toBe("invalid_token")
  await app.mail.wait(email, since)
})

test("someone who only used GitHub adds a password this way", async () => {
  const email = newEmail()
  const github = app.browser()
  await app.through(github, "github", { id: newId(), email })
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  const since = app.mail.mails.length
  await app.browser().post("/auth/reset-password/finish", { token, password: PASSWORD })
  // An earlier holder of the address may have linked it.
  expect((await app.mail.wait(email, since)).text).toContain("GitHub can still open this account")
  const browser = app.browser()
  expect((await browser.signIn(email)).body.user).toMatchObject({ has_password: true, providers: ["github"] })
})

test("an unknown address gets no mail", async () => {
  const email = newEmail()
  await app.browser().post("/auth/reset-password", { email })
  expect(await app.mail.none(email)).toBe(true)
})

test("the link in the mail never comes from the request", async () => {
  const { email } = await app.member()
  const since = app.mail.mails.length
  const evil = "evil.example"
  await app.browser().send("POST", "/auth/reset-password", {
    json: { email }, headers: { host: evil, "x-forwarded-host": evil, "x-forwarded-proto": "https", forwarded: `host=${evil}` },
  })
  const mail = await app.mail.wait(email, since)
  expect(mail.raw).not.toContain(evil)
  expect(mail.text).toContain(`${app.origin}/reset-password/finish#token=`)
})

test("one link with two new passwords at once: one wins", async () => {
  const { email } = await app.member()
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  const passwords = Array.from({ length: 6 }, (_, i) => `a different password ${i}`)
  const answers = await Promise.all(passwords.map((password) => app.browser().post("/auth/reset-password/finish", { token, password })))
  const won = answers.findIndex((a) => a.status === 200)
  expect(answers.filter((a) => a.status === 200)).toHaveLength(1)
  expect((await app.browser().signIn(email, passwords[won]!)).status).toBe(200)
})

test("two links pressed at once: one wins, and the other is told so", async () => {
  for (let round = 0; round < 8; round++) {
    const { email } = await app.member()
    const links = [await app.link(app.browser(), "/auth/reset-password", email), await app.link(app.browser(), "/auth/reset-password", email)]
    const answers = await Promise.all(links.map(({ token }) => app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })))
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400])
  }
})

test("the old password cannot slip in while it is being replaced", async () => {
  for (let round = 0; round < 12; round++) {
    const { email, id } = await app.member()
    const { token } = await app.link(app.browser(), "/auth/reset-password", email)
    const finish = app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
    const attempts = [0, 4, 8, 12].map(async (wait) => {
      await Bun.sleep(wait)
      return app.browser().signIn(email, PASSWORD)
    })
    expect((await finish).status).toBe(200)
    await Promise.all(attempts)
    expect(await app.sessions(id)).toHaveLength(0)
  }
})

test("a reset link opens nothing once the account has another address", async () => {
  const { email, id } = await app.member()
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  // As when the mail was still being made while the address changed.
  await app.db`UPDATE auth_user SET email = ${newEmail("moved")} WHERE id = ${id}`
  const answer = await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
  expect(answer.body.error.code).toBe("invalid_token")
})

test("whoever holds a stolen session cannot change the password just after a reset", async () => {
  for (let round = 0; round < 12; round++) {
    const { email, browser: thief } = await app.member()
    const { token } = await app.link(app.browser(), "/auth/reset-password", email)
    const reset = app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
    await Bun.sleep(round)
    const [owner, change] = await Promise.all([reset, thief.post("/auth/password", { password: "the thief picks this one" })])
    // Whichever came first ended the other's link or session.
    expect([owner.status, change.status].filter((s) => s === 200)).toHaveLength(1)
  }
})
