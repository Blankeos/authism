import { expect, test } from "bun:test"
import { OTHER_PASSWORD, PASSWORD, newEmail, newId, startApp } from "../lib/harness"

const app = await startApp()

test("a wrong password, an unknown address and an account without a password look the same", async () => {
  const { email } = await app.member()
  const provider = newEmail()
  await app.through(app.browser(), "google", { id: newId(), email: provider })
  const answers = []
  for (const who of [email, newEmail(), provider, "not an address"]) {
    const answer = await app.browser().signIn(who, OTHER_PASSWORD)
    expect(answer.status).toBe(401)
    expect(answer.cookies.filter((c) => c.value)).toEqual([])
    answers.push(answer.text)
  }
  expect(JSON.parse(answers[0]!).error.code).toBe("invalid_credentials")
  expect(new Set(answers).size).toBe(1)
})

test("and take as long", async () => {
  const { email } = await app.member()
  const provider = newEmail()
  await app.through(app.browser(), "google", { id: newId(), email: provider })
  const took: Record<string, number[]> = { known: [], unknown: [], provider: [] }
  // The quickest of each: a busy machine only ever makes one slower. A few more rounds when it is very busy.
  const quickest = (kind: string) => Math.min(...took[kind]!)
  const alike = () => ["unknown", "provider"].every((kind) => quickest(kind) / quickest("known") > 0.6)
  for (let i = 0; i < 12 || (i < 60 && !alike()); i++)
    for (const [kind, who] of [["known", email], ["unknown", newEmail()], ["provider", provider]] as const) {
      const browser = app.browser()
      const started = performance.now()
      await browser.signIn(who, OTHER_PASSWORD)
      took[kind]!.push(performance.now() - started)
    }
  // Without the dummy hash an unknown address answers many times faster.
  expect(quickest("unknown") / quickest("known")).toBeGreaterThan(0.6)
  expect(quickest("provider") / quickest("known")).toBeGreaterThan(0.6)
})

test("signing in always makes a new session, and ends the one it replaces", async () => {
  const { email, browser, id } = await app.member()
  const first = browser.token!
  await browser.signIn(email)
  expect(browser.token).not.toBe(first)
  expect(await app.sessions(id)).toHaveLength(1)

  // A cookie planted before the sign-in opens nothing afterwards.
  const victim = app.browser()
  const planted = "p".repeat(43)
  victim.jar.set("auth_session", planted)
  await victim.signIn(email)
  expect(victim.token).not.toBe(planted)
  const attacker = app.browser()
  attacker.jar.set("auth_session", planted)
  expect(await attacker.user()).toBeNull()
})

test("a hash made with other settings still works, and is made again", async () => {
  for (const [memoryCost, timeCost] of [[8192, 1], [65536, 3]] as const) {
    const { email, id } = await app.member()
    const old = await Bun.password.hash(PASSWORD, { algorithm: "argon2id", memoryCost, timeCost })
    await app.db`UPDATE auth_account SET password_hash = ${old} WHERE provider = 'password' AND user_id = ${id}`
    // Two at once: the first stores the new hash while the second still checks the old one.
    const answers = await Promise.all([app.browser().signIn(email), app.browser().signIn(email)])
    expect(answers.map((a) => a.status)).toEqual([200, 200])
    const stored = async () => (await app.db`SELECT password_hash FROM auth_account WHERE provider = 'password' AND user_id = ${id}`)[0].password_hash as string
    for (let i = 0; i < 150 && (await stored()) === old; i++) await Bun.sleep(20)
    expect(await stored()).not.toContain(`m=${memoryCost},`)
    expect((await app.browser().signIn(email)).status).toBe(200)
  }
})
