import { expect, test } from "bun:test"
import { OTHER_PASSWORD, PASSWORD, linkIn, newEmail, newId, now, startApp } from "../lib/harness"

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

test("a reset leaves what the owner linked, and names it", async () => {
  const { email } = await app.member()
  await app.through(app.browser(), "github", { id: newId(), email })
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  const since = app.mail.mails.length
  await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
  expect((await app.mail.wait(email, since)).text).toContain("GitHub can still open this account")
  expect((await app.browser().signIn(email, OTHER_PASSWORD)).body.user.providers).toEqual(["github"])
})

test("nothing but a finished reset ends the links in the inbox", async () => {
  // An earlier holder who signed up by mail is still in. Whoever has the inbox now must always get in.
  const { email, browser } = await app.member()
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  await app.through(browser, "github", { id: newId(), email: newEmail() }, { link: true })
  expect((await browser.delete("/auth/providers/github")).status).toBe(200)
  expect((await browser.post("/auth/password", { password: "a stone in the soup" })).status).toBe(200)
  expect((await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
  expect(await browser.user()).toBeNull()
})

test("a reset leaves another account's session in this browser alone", async () => {
  const { email } = await app.member()
  const other = await app.member()
  const { token } = await app.link(other.browser, "/auth/reset-password", email)
  await other.browser.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
  expect((await other.browser.user()).id).toBe(other.id)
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
  // It says so before anyone has thought of a password.
  expect((await app.browser().post("/auth/link", { token })).body.error?.code).toBe("invalid_token")
  const answer = await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
  expect(answer.body.error.code).toBe("invalid_token")
})

test("a link that can't be saved doesn't count", async () => {
  const { email } = await app.member()
  const before = app.output.length
  await app.failing("INSERT", "auth_token", async () => {
    await app.browser().post("/auth/reset-password", { email })
    for (let i = 0; i < 200 && app.output.length === before; i++) await Bun.sleep(20)
  })
  expect(await app.db`SELECT count FROM auth_limit WHERE key = ${`mail:reset_password:${email}`}`).toHaveLength(0)
})

test("whoever holds a stolen session cannot change the password just after a reset", async () => {
  for (let round = 0; round < 12; round++) {
    const { email, browser: thief } = await app.member()
    const { token } = await app.link(app.browser(), "/auth/reset-password", email)
    const reset = app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
    await Bun.sleep(round)
    const [owner] = await Promise.all([reset, thief.post("/auth/password", { password: "the thief picks this one" })])
    // If the thief was first, the reset still comes after it.
    expect(owner.status).toBe(200)
    expect(await thief.user()).toBeNull()
    expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(200)
  }
})

// SQLite has one writer at a time: the request itself waits, and then there is no account.
test.skipIf(app.db.options.adapter === "sqlite")("deleting the account at that moment doesn't stop the mail", async () => {
  const { email, id } = await app.member()
  const since = app.mail.mails.length
  const asked = await app.during((tx) => tx`DELETE FROM auth_user WHERE id = ${id}`, () => app.browser().post("/auth/reset-password", { email }))
  expect(asked.status).toBe(200)
  const { token } = linkIn(await app.mail.wait(email, since, (mail) => linkIn(mail) !== null))!
  // It is as good as one made just before: it opens nothing that was made from this inbox since.
  expect((await app.browser().post("/auth/reset-password/finish", { token, password: PASSWORD })).body.error.code).toBe("invalid_token")
})
