import { expect, test } from "bun:test"
import { DAY, newEmail, now, startApp } from "../lib/harness"

const app = await startApp()

test("you see and end your own sessions, and only yours", async () => {
  const { email, browser } = await app.member()
  const phone = app.browser()
  await phone.signIn(email)
  const list = (await browser.get("/auth/sessions")).body.sessions
  expect(list).toHaveLength(2)
  expect(list.filter((s: any) => s.current)).toHaveLength(1)
  const other = list.find((s: any) => !s.current)
  expect(other.ip).toBe(phone.address)
  for (const token of [browser.token!, phone.token!]) expect(JSON.stringify(list)).not.toContain(token)

  const stranger = (await app.member()).browser
  const theirs = await stranger.delete(`/auth/sessions/${other.id}`)
  const nothing = await stranger.delete("/auth/sessions/none")
  expect([theirs.status, theirs.text]).toEqual([404, nothing.text])
  expect(await phone.user()).not.toBeNull()

  expect((await browser.delete(`/auth/sessions/${other.id}`)).status).toBe(200)
  expect(await phone.user()).toBeNull()
  expect((await browser.user()).email).toBe(email)
})

test("signing out ends the session itself, not just the cookie", async () => {
  const { browser, id } = await app.member()
  const kept = browser.token!
  await browser.post("/auth/sign-out")
  expect(browser.token).toBeUndefined()
  expect(await app.sessions(id)).toHaveLength(0)
  const thief = app.browser()
  thief.jar.set("auth_session", kept)
  expect(await thief.user()).toBeNull()
})

test("signing out everywhere ends every session", async () => {
  const { email, browser, id } = await app.member()
  const phone = app.browser()
  await phone.signIn(email)
  expect((await browser.delete("/auth/sessions")).status).toBe(200)
  expect(browser.token).toBeUndefined()
  expect(await phone.user()).toBeNull()
  expect(await app.sessions(id)).toHaveLength(0)
})

test("a session ends when it expires, everywhere it is used", async () => {
  const { browser, id } = await app.member()
  await app.db`UPDATE auth_session SET expires_at = ${now() - 1} WHERE user_id = ${id}`
  expect((await browser.get("/auth/sessions")).status).toBe(401)
  expect((await browser.leave("google", { link: true })).status).toBe(401)
  expect(await browser.user()).toBeNull()
})

test("use keeps a session alive, written at most once an hour", async () => {
  const { browser, id } = await app.member()
  const set = (used: number, expires: number) =>
    app.db`UPDATE auth_session SET last_used_at = ${used}, expires_at = ${expires} WHERE user_id = ${id}`
  await set(now() - 1800, now() + 5 * DAY)
  expect((await browser.get("/auth")).cookies).toEqual([])
  const [quiet] = await app.sessions(id)
  expect(Number(quiet.expires_at)).toBeLessThan(now() + 5 * DAY + 10)

  await set(now() - 7200, now() + 5 * DAY)
  const answer = await browser.get("/auth")
  const [used] = await app.sessions(id)
  expect(Math.abs(Number(used.expires_at) - now() - 7 * DAY)).toBeLessThan(10)
  expect(Math.abs(Number(used.last_used_at) - now())).toBeLessThan(10)
  expect(Math.abs(Number(answer.cookies[0]!.attributes["max-age"]) - 7 * DAY)).toBeLessThan(10)
})

test("no session outlives 30 days, however much it is used", async () => {
  const { browser, id } = await app.member()
  const made = now() - 28 * DAY
  await app.db`UPDATE auth_session SET created_at = ${made}, last_used_at = ${now() - DAY}, expires_at = ${now() + DAY} WHERE user_id = ${id}`
  expect(await browser.user()).not.toBeNull()
  const [session] = await app.sessions(id)
  expect(Number(session.expires_at)).toBe(made + 30 * DAY)
})

test("a user agent of any bytes and any length is kept, cut", async () => {
  const { email } = await app.member({ email: newEmail() })
  const browser = app.browser()
  const answer = await browser.send("POST", "/auth/sign-in", {
    json: { email, password: "a quiet river at dawn" }, headers: { "user-agent": "\xff\xe9".repeat(1500) },
  })
  expect(answer.status).toBe(200)
  expect(answer.body.session.user_agent).toBe("\ufffd".repeat(400))
  // "Zoë 🦊" as UTF-8, one character per byte.
  const named = await browser.send("POST", "/auth/sign-in", {
    json: { email, password: "a quiet river at dawn" }, headers: { "user-agent": Buffer.from("Zoë 🦊").toString("latin1") },
  })
  expect(named.body.session.user_agent).toBe("Zoë 🦊")
})

test("the hourly renewal never brings back a token that was just replaced", async () => {
  const { browser, id } = await app.member()
  await app.db`UPDATE auth_session SET last_used_at = last_used_at - 7200 WHERE user_id = ${id}`
  // An unlink at that moment keeps the session, and gives it another token.
  const answer = await app.during(
    (tx) => tx`UPDATE auth_session SET token_hash = ${"0".repeat(64)} WHERE user_id = ${id}`,
    () => browser.get("/auth"),
  )
  expect([answer.body.user, answer.cookies]).toEqual([null, []])
})
