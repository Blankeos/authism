import { expect, test } from "../lib/check"
import { OTHER_PASSWORD, PASSWORD, linkIn, newEmail, now, startApp } from "../lib/harness"
import { ANY, PROVIDERS } from "../lib/providers"

const app = await startApp()

test("an account exists only once its inbox has answered", async () => {
  const browser = app.browser()
  const email = newEmail()
  const { page, token } = await app.link(browser, "/auth/sign-up", email)
  expect(page).toBe(`${app.origin}/sign-up/finish`)
  expect(await app.db`SELECT id FROM auth_user WHERE email = ${email}`).toHaveLength(0)
  expect(await browser.user()).toBeNull()

  // Looking at the link, as a mail scanner may, uses nothing up.
  for (let i = 0; i < 2; i++) expect((await browser.post("/auth/link", { token })).body).toEqual({ purpose: "sign_up", email })

  const done = await browser.post("/auth/sign-up/finish", { token, password: PASSWORD, name: "  Ana Reyes " })
  expect(done.status).toBe(200)
  const { user, session } = done.body
  expect(user).toEqual({ id: expect.any(String), email, email_confirmed: true, name: "Ana Reyes", picture: null, created_at: expect.any(Number), has_password: true, providers: [] })
  expect(Math.abs(user.created_at - now())).toBeLessThan(60)
  expect(session).toEqual({
    id: expect.any(String), created_at: expect.any(Number), last_used_at: expect.any(Number),
    expires_at: session.created_at + 7 * 86400, ip: browser.address, user_agent: expect.any(String), current: true,
  })

  const cookie = done.cookies.find((c) => c.name === "auth_session")!
  expect(cookie.value).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(cookie.attributes).toMatchObject({ path: "/", httponly: "", samesite: "Lax" })
  expect(cookie.attributes).not.toHaveProperty("domain")
  expect(Math.abs(Number(cookie.attributes["max-age"]) - 7 * 86400)).toBeLessThan(5)
  expect((await browser.get("/auth")).body).toEqual({ user, session })

  const again = await app.browser().post("/auth/sign-up/finish", { token, password: OTHER_PASSWORD })
  expect(again.body.error.code).toBe("invalid_token")
})

test("the database holds nothing that signs anyone in", async () => {
  const { browser, email } = await app.member()
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  if (ANY in PROVIDERS) await browser.leave(ANY)
  const everything = await app.everything()
  for (const secret of [browser.token!, token, PASSWORD, ...(ANY in PROVIDERS ? [browser.jar.get("auth_flow")!] : [])]) {
    expect(secret.length).toBeGreaterThan(10)
    expect(everything).not.toContain(secret)
  }
  const [{ token_hash }] = await app.db`SELECT token_hash FROM auth_session WHERE token_hash = ${new Bun.CryptoHasher("sha256").update(browser.token!).digest("hex")}`
  expect(token_hash).toHaveLength(64)
  const [{ password_hash }] = await app.db`SELECT password_hash FROM auth_account WHERE provider = 'password' AND user_id = (SELECT id FROM auth_user WHERE email = ${email})`
  const [, m, t] = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=\d+\$[^$]{22,}\$[^$]{22,}$/.exec(password_hash)!.map(Number)
  expect(m).toBeGreaterThanOrEqual(19456)
  expect(t).toBeGreaterThanOrEqual(2)
})

test("a stranger cannot tell who has an account", async () => {
  const { email: known } = await app.member()
  const unknown = newEmail()
  const since = app.mail.mails.length
  // Mail and lookups may be slow: nobody waits for them.
  app.mail.delay = 1500
  const answers = []
  for (const path of ["/auth/sign-up", "/auth/reset-password"])
    for (const email of [known, unknown]) {
      const started = performance.now()
      const answer = await app.browser().post(path, { email })
      expect(performance.now() - started).toBeLessThan(1000)
      answers.push([answer.status, answer.text, [...answer.headers.keys()].sort().join()])
    }
  app.mail.delay = 0
  expect(new Set(answers.map(String)).size).toBe(1)
  // The owner is told, without a link that could make a second account.
  const told = await waitFor(() => app.mail.mails.slice(since).find((m) => m.to === known && !linkIn(m)))
  expect(told!.text).toContain(`${app.origin}/sign-in`)
})

test("weak passwords are refused and the link still works", async () => {
  const browser = app.browser()
  const email = newEmail()
  const { token } = await app.link(browser, "/auth/sign-up", email)
  const finish = (password: string, name?: string) => browser.post("/auth/sign-up/finish", { token, password, name })
  for (const weak of ["", "kx 7vqm", "👍🎉🎈🎂🎁🎄🎃", "password", "Football1", "1q2w3e4r", "P@ssw0rd", "Welcome@123", "PasswordPassword", "123456789123456789", "aabbccddaabb", email, email.toUpperCase(), email.split("@")[0]!, "x1y2z3".repeat(200)])
    expect([weak.slice(0, 30), (await finish(weak)).body.error?.code]).toEqual([weak.slice(0, 30), "weak_password"])
  for (const name of ["", "   ", "a".repeat(101), "two\nlines"])
    expect((await finish(PASSWORD, name)).body.error.code).toBe("invalid_request")
  expect((await finish(PASSWORD)).status).toBe(200)
})

test("a password is kept exactly: spaces, any letters, up to 1024 bytes", async () => {
  for (const password of ["kx 7vqmz", "密码要很长才可以", "  leading and trailing  ", "🎉🎈🎂🎁🎄🎃🎆🎇🎍🎎🎏🎐🎑🎒🎓", "y1z2-".repeat(204) + "abcd"]) {
    const { email } = await app.member({ password })
    expect((await app.browser().signIn(email, password)).status).toBe(200)
    expect((await app.browser().signIn(email, password.trim().slice(0, -1))).status).toBe(401)
  }
})

test("a link works for its own purpose, and until it expires", async () => {
  const { email } = await app.member()
  const browser = app.browser()
  const fresh = newEmail()
  const signUp = await app.link(browser, "/auth/sign-up", fresh)
  const reset = await app.link(browser, "/auth/reset-password", email)
  const refused = async (path: string, token: string) =>
    expect((await browser.post(path, { token, password: OTHER_PASSWORD })).body.error.code).toBe("invalid_token")
  await refused("/auth/sign-up/finish", reset.token)
  await refused("/auth/reset-password/finish", signUp.token)
  await refused("/auth/sign-up/finish", "")
  await refused("/auth/sign-up/finish", "a".repeat(43))
  await refused("/auth/sign-up/finish", `${signUp.token} `)

  const [{ expires_at }] = await app.db`SELECT expires_at FROM auth_token WHERE email = ${fresh}`
  expect(Math.abs(Number(expires_at) - now() - 86400)).toBeLessThan(10)
  await app.db`UPDATE auth_token SET expires_at = ${now() - 1} WHERE email = ${fresh}`
  await refused("/auth/sign-up/finish", signUp.token)
  expect((await browser.post("/auth/link", { token: signUp.token })).body.error.code).toBe("invalid_token")
})

test("one link pressed many times at once makes one account", async () => {
  const email = newEmail()
  const { token } = await app.link(app.browser(), "/auth/sign-up", email)
  const answers = await Promise.all(Array.from({ length: 8 }, () => app.browser().post("/auth/sign-up/finish", { token, password: PASSWORD })))
  expect(answers.filter((a) => a.status === 200)).toHaveLength(1)
  for (const a of answers.filter((a) => a.status !== 200)) expect(["invalid_token", "email_taken"]).toContain(a.body.error.code)
})

test("two links for one address, pressed at once, make one account", async () => {
  for (let round = 0; round < 8; round++) {
    const email = newEmail()
    const links = [await app.link(app.browser(), "/auth/sign-up", email), await app.link(app.browser(), "/auth/sign-up", email)]
    const answers = await Promise.all(links.map(({ token }) => app.browser().post("/auth/sign-up/finish", { token, password: PASSWORD })))
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1)
    expect(await app.db`SELECT id FROM auth_user WHERE email = ${email}`).toHaveLength(1)
  }
})

test("one address is one account, however it is typed, and look-alikes are not addresses", async () => {
  const { email } = await app.member()
  expect((await app.browser().signIn(`  ${email.toUpperCase()} `)).status).toBe(200)
  const browser = app.browser()
  for (const bad of ["", "ana", "@example.com", "ana@", "ana@example", "ana@.com", "ana@example.com.", "a@b@example.com", "ana reyes@example.com", "ana@exam\u0131ple.com", "\u212Aim@example.com", "ana@example.com\r\nBcc: all@example.com", "<ana@example.com>", "ana@example.com,bob@example.com", `${"a".repeat(250)}@example.com`])
    expect([bad.slice(0, 30), (await browser.post("/auth/sign-up", { email: bad })).body.error?.code]).toEqual([bad.slice(0, 30), "invalid_email"])
})

async function waitFor<T>(look: () => T | undefined) {
  for (let i = 0; i < 500; i++) {
    const found = look()
    if (found) return found
    await Bun.sleep(10)
  }
}
