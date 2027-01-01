import { expect, test } from "../lib/check"
import { DAY, OTHER_PASSWORD, PASSWORD, linkIn, newEmail, newId, now, startApp, until } from "../lib/harness"
import { ANY, ONE, PROVIDERS } from "../lib/providers"

const app = await startApp()
const count = (key: string, n: number, until = now() + 600) =>
  app.db`INSERT INTO auth_limit (key, count, resets_at) VALUES (${key}, ${n}, ${until}) ON CONFLICT (key) DO UPDATE SET count = excluded.count, resets_at = excluded.resets_at`

test("five guesses, then even the right password waits, the same for an unknown address", async () => {
  const { email } = await app.member()
  const seen = []
  for (const who of [email, newEmail()]) {
    const browser = app.browser()
    const answers = []
    for (let i = 0; i < 6; i++) answers.push(await browser.signIn(i % 2 ? who : who.toUpperCase(), i === 5 ? PASSWORD : OTHER_PASSWORD))
    expect(answers.map((a) => a.status)).toEqual([401, 401, 401, 401, 401, 429])
    const last = answers[5]!
    const wait = Number(last.headers.get("retry-after"))
    expect(wait).toBeGreaterThan(890 - 30)
    expect(wait).toBeLessThanOrEqual(900)
    seen.push(last.text)
  }
  expect(JSON.parse(seen[0]!).error.code).toBe("too_many_requests")
  expect(seen[0]).toBe(seen[1]!)
  // The owner, somewhere else, is not locked out.
  expect((await app.browser().signIn(email)).status).toBe(200)
})

test("a right password starts the count again, and so does time", async () => {
  const { email } = await app.member()
  const browser = app.browser()
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 4; i++) await browser.signIn(email, OTHER_PASSWORD)
    expect((await browser.signIn(email)).status).toBe(200)
  }
  for (let i = 0; i < 6; i++) await browser.signIn(email, OTHER_PASSWORD)
  await app.db`UPDATE auth_limit SET resets_at = ${now() - 1} WHERE key LIKE ${`%${email}%`}`
  expect((await browser.signIn(email)).status).toBe(200)
})

test("many guesses at the same moment are still only five", async () => {
  const { email } = await app.member()
  const { address } = app.browser()
  const answers = await Promise.all(Array.from({ length: 25 }, () => app.browser(address).signIn(email, OTHER_PASSWORD)))
  expect(answers.filter((a) => a.status === 401)).toHaveLength(5)
  expect(answers.filter((a) => a.status === 429)).toHaveLength(20)
})

test("writing your own X-Forwarded-For does not make you someone new", async () => {
  const { email } = await app.member()
  const real = "203.0.113.9"
  const statuses = []
  for (let i = 0; i < 6; i++) statuses.push((await app.browser(`198.51.100.${i}, 10.0.0.${i}, ${real}`).signIn(email, OTHER_PASSWORD)).status)
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
})

test("one IPv6 network is one address, and IPv4 inside IPv6 is IPv4", async () => {
  for (const addresses of [
    ["2001:db8:1:2::1", "2001:db8:1:2:ffff::2", "2001:0db8:0001:0002:3::", "2001:db8:1:2:a:b:c:d", "2001:DB8:1:2::9", "2001:db8:1:2::10"],
    ["198.51.100.77", "::ffff:198.51.100.77", "198.51.100.77", "::ffff:c633:644d", "198.51.100.77", "::ffff:198.51.100.77"],
  ]) {
    const { email } = await app.member()
    const statuses = []
    for (const address of addresses) statuses.push((await app.browser(address).signIn(email, OTHER_PASSWORD)).status)
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
  }
  const { email } = await app.member()
  for (let i = 0; i < 6; i++) expect((await app.browser(`2001:db8:9:${i}::1`).signIn(email, OTHER_PASSWORD)).status).toBe(401)
})

test("a hundred guesses from everywhere pause the password, not the account", async () => {
  const { email } = await app.member()
  await count(`sign_in_email:${email}`, 100, now() + DAY)
  const refused = await app.browser().signIn(email)
  expect(refused.status).toBe(429)
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(DAY - 60)
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
  expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(200)
})

test("the owner signing in does not hand a guesser a new hundred", async () => {
  const { email } = await app.member()
  await count(`sign_in_email:${email}`, 98, now() + DAY)
  expect((await app.browser().signIn(email)).status).toBe(200)
  expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(401)
  expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(429)
})

test("one address has its own limits", async () => {
  const { email, browser: member } = await app.member()
  const browser = app.browser()
  await count(`sign_in_address:${browser.address}`, 100)
  await count(`mail_address:${browser.address}`, 20)
  await count(`start_address:${browser.address}`, 60)
  const rows = () => app.db`SELECT key, count FROM auth_limit WHERE key LIKE ${`%${browser.address}`} ORDER BY key`.then(JSON.stringify)
  const before = await rows()
  expect((await browser.signIn(email)).status).toBe(429)
  expect((await browser.post("/auth/sign-up", { email: newEmail() })).status).toBe(429)
  expect((await browser.post("/auth/reset-password", { email })).status).toBe(429)
  if (ANY in PROVIDERS) expect((await browser.leave(ANY)).url).toEndWith("/sign-in?error=too_many_requests")
  // Refusing writes nothing, so it can go on all day without keeping the database busy.
  expect(await rows()).toBe(before)
  member.address = browser.address
  expect((await member.post("/auth/email", { email: newEmail() })).status).toBe(429)
  if (ANY in PROVIDERS) expect((await member.leave(ANY, { link: true })).status).toBe(429)
})

test("a sign-in counts for the address it came from, whoever it is for", async () => {
  const browser = app.browser()
  await count(`sign_in_address:${browser.address}`, 98)
  const statuses = []
  for (let i = 0; i < 3; i++) statuses.push((await browser.signIn(newEmail())).status)
  expect(statuses).toEqual([401, 401, 429])
})

test("an IPv6 network is written the same way everywhere", async () => {
  await count("sign_in_address:2001:db8:0:0::/64", 100)
  expect((await app.browser("2001:0DB8::1:0:0:9").signIn(newEmail())).status).toBe(429)
})

test("choosing passwords is slow work for the server, so it is counted", async () => {
  const { browser, email } = await app.member()
  const statuses = []
  for (let i = 0; i < 11; i++) statuses.push((await browser.post("/auth/password", { password: `${OTHER_PASSWORD} ${i}` })).status)
  expect(statuses).toEqual([...Array(10).fill(200), 429])
  // The way back in counts by itself.
  const reset = await app.link(browser, "/auth/reset-password", email)
  const signUp = await app.link(browser, "/auth/sign-up", newEmail())
  for (const [path, { token }] of [["/auth/reset-password/finish", reset], ["/auth/sign-up/finish", signUp]] as const) {
    const key = `set_password:${new Bun.CryptoHasher("sha256").update(token).digest("hex")}`
    await count(key, 10)
    expect([path, (await app.browser().post(path, { token, password: PASSWORD })).status]).toEqual([path, 429])
    await app.db`DELETE FROM auth_limit WHERE key = ${key}`
    expect([path, (await app.browser().post(path, { token, password: PASSWORD })).status]).toEqual([path, 200])
  }
})

/** How many mails with this in them have come to an address since: waits for as many as there should be, and for one too many. */
const came = async (email: string, words: string, since: number, want: number) => {
  const all = () => app.mail.mails.slice(since).filter((mail) => mail.to === email && mail.text.includes(words)).length
  await until(() => all() >= want)
  await app.noMail(email)
  return all()
}

test("an inbox gets at most five mails an hour of each kind, and the answer never tells", async () => {
  const { email: known, browser } = await app.member()
  const unknown = newEmail()
  for (const email of [known, unknown]) {
    const since = app.mail.mails.length
    const ask = async (path: string, as = email) => (await app.browser().post(path, { email: as })).status
    for (let i = 0; i < 7; i++) expect(await ask("/auth/sign-up", i % 2 ? email : email.toUpperCase())).toBe(200)
    for (let i = 0; i < 7; i++) expect(await ask("/auth/reset-password")).toBe(200)
    for (let i = 0; i < 5; i++) expect((await browser.post("/auth/email", { email })).status).toBe(200)
    expect((await browser.post("/auth/email", { email })).status).toBe(429)
    const isKnown = email === known
    for (const [words, want] of [["/reset-password/finish#", isKnown ? 5 : 0], ["/sign-up/finish#", isKnown ? 0 : 5], ["/change-email/finish#", isKnown ? 0 : 5], [`${app.origin}/sign-in`, isKnown ? 5 : 0]] as const)
      expect([words, await came(email, words, since, want)]).toEqual([words, want])
  }
})

test("sign-ups asked for while someone else has the address do not use up the owner's", async () => {
  const email = newEmail()
  const squatter = app.browser()
  await app.through(squatter, ANY, { id: newId(), email })
  const since = app.mail.mails.length
  for (let i = 0; i < 5; i++) await app.browser().post("/auth/sign-up", { email })
  expect(await came(email, `${app.origin}/sign-in`, since, 5)).toBe(5)
  await squatter.delete("/auth/user")
  const { token } = await app.link(app.browser(), "/auth/sign-up", email)
  expect((await app.browser().post("/auth/sign-up/finish", { token, password: PASSWORD })).status).toBe(200)
})

test("a finished reset makes room for the next one", async () => {
  const { email } = await app.member()
  const since = app.mail.mails.length
  for (let i = 0; i < 5; i++) await app.browser().post("/auth/reset-password", { email })
  expect(await came(email, "/reset-password/finish#", since, 5)).toBe(5)
  const { token } = linkIn(app.mail.mails.findLast((mail) => mail.to === email)!)!
  expect((await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
  await app.link(app.browser(), "/auth/reset-password", email)
})

test("nobody can use up someone's resets before there is an account, nor their change of email", async () => {
  const email = newEmail()
  for (let i = 0; i < 6; i++) await app.browser().post("/auth/reset-password", { email })
  const [stranger, owner] = [(await app.member()).browser, app.browser()]
  const since = app.mail.mails.length
  for (let i = 0; i < 6; i++) await stranger.post("/auth/email", { email })
  expect(await came(email, "/change-email/finish#", since, 5)).toBe(5)
  await app.through(owner, ONE, { id: newId(), email: null })
  const { token } = await app.link(owner, "/auth/email", email)
  expect((await owner.post("/auth/email/finish", { token })).status).toBe(200)
  await app.link(app.browser(), "/auth/reset-password", email)
})

test("a blocked address leaves nothing behind for each email it tries", async () => {
  const browser = app.browser()
  await count(`sign_in_address:${browser.address}`, 100)
  const email = newEmail()
  expect((await browser.signIn(email)).status).toBe(429)
  expect(await app.db`SELECT key FROM auth_limit WHERE key LIKE ${`%${email}%`}`).toHaveLength(0)
})
