import { describe, expect, test } from "../lib/check"
import { type App, OTHER_PASSWORD, PASSWORD, newEmail, newId, now, onlyRunning, startApp, tryToStart } from "../lib/harness"
import { ANY, ONE, called } from "../lib/providers"

const app = await startApp()
const codeOf = (answer: { status: number; body: any }) => [answer.status, answer.body?.error?.code]
const finish = (browser: ReturnType<App["browser"]>, code: string) => browser.post("/auth/sign-in/code/finish", { code })
/** Another code than this one. */
const wrong = (code: string, by = 1) => String((Number(code) + by) % 1e8).padStart(8, "0")
const NO = [400, "invalid_code"]

test("a code signs in once, only in the browser that asked, also typed with its space", async () => {
  const { email, id } = await app.member()
  const [browser, other] = [app.browser(), app.browser()]
  const code = await app.code(browser, email)
  // Looked for in all that was printed, at the end.
  app.secret(code, 8)
  await app.code(other, email)
  expect(codeOf(await finish(other, code))).toEqual(NO)
  expect(codeOf(await finish(app.browser(), code))).toEqual(NO)
  const cookie = new Map(browser.jar)
  const done = await finish(browser, `${code.slice(0, 4)} ${code.slice(4)}`)
  expect([done.status, done.body.user.id, done.body.session.current]).toEqual([200, id, true])
  expect(await browser.user()).toMatchObject({ id, has_password: true })
  browser.jar = cookie
  expect(codeOf(await finish(browser, code))).toEqual(NO)
})

test("whoever reads the table can't find the code in it", async () => {
  const [browser, email] = [app.browser(), newEmail()]
  const code = await app.code(browser, email)
  const [row] = await app.db`SELECT * FROM auth_token WHERE email = ${email}`
  expect(JSON.stringify(row)).not.toContain(code)
  // Not even with the cookie of the browser that asked, which may be their own.
  const [secret = ""] = browser.jar.values()
  for (const text of [code, ...["", ".", ":", " ", "|"].flatMap((gap) => [secret + gap + code, code + gap + secret])])
    expect(new Bun.CryptoHasher("sha256").update(text).digest("hex")).not.toBe(row.token_hash)
})

test("the cookie of a code can't be read by a page, and nothing tells who has an account", async () => {
  const { email } = await app.member()
  const answers = await Promise.all([email, newEmail()].map((one) => app.browser().post("/auth/sign-in/code", { email: one })))
  for (const { status, text, cookies } of answers) {
    expect([status, text]).toEqual([200, answers[0]!.text])
    expect(cookies).toHaveLength(1)
    expect(cookies[0]!.attributes).toMatchObject({ path: "/", httponly: "", samesite: "Lax", "max-age": "600" })
  }
})

test("a new address gets an account, and only with the right code", async () => {
  const [browser, email] = [app.browser(), newEmail()]
  const code = await app.code(browser, email)
  expect(codeOf(await finish(browser, wrong(code)))).toEqual(NO)
  expect(await app.db`SELECT id FROM auth_user WHERE email = ${email}`).toHaveLength(0)
  expect((await finish(browser, code)).body.user).toMatchObject({ email, email_confirmed: true, has_password: false, providers: [] })
  expect((await browser.post("/auth/password", { password: PASSWORD })).status).toBe(200)
  expect((await app.browser().signIn(email)).status).toBe(200)
})

test("two codes for one new address at once make one account", async () => {
  for (let round = 0; round < 5; round++) {
    const [email, a, b] = [newEmail(), app.browser(), app.browser()]
    const codes = [await app.code(a, email), await app.code(b, email)]
    const answers = await Promise.all([finish(a, codes[0]!), finish(b, codes[1]!)])
    expect(answers.map((one) => one.status)).toEqual([200, 200])
    expect(answers[0]!.body.user.id).toBe(answers[1]!.body.user.id)
  }
})

test("five wrong tries are all there are, also at the same moment", async () => {
  const { email } = await app.member()
  const browser = app.browser()
  const code = await app.code(browser, email)
  const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => finish(browser, wrong(code, i + 1))))
  expect(tries.map(codeOf)).toEqual(tries.map(() => NO))
  expect(codeOf(await finish(browser, code))).toEqual(NO)
  // Four leave one.
  const again = app.browser()
  const next = await app.code(again, email)
  for (let i = 1; i < 5; i++) await finish(again, wrong(next, i))
  expect((await finish(again, next)).status).toBe(200)
})

test("a code is good for ten minutes, and ends with a reset", async () => {
  const { email } = await app.member()
  const browser = app.browser()
  let code = await app.code(browser, email)
  const [{ expires_at }] = await app.db`SELECT expires_at FROM auth_token WHERE email = ${email} AND purpose = 'sign_in'`
  expect(Math.abs(expires_at - now() - 600)).toBeLessThan(60)
  await app.db`UPDATE auth_token SET expires_at = ${now() - 1} WHERE email = ${email}`
  expect(codeOf(await finish(browser, code))).toEqual(NO)

  code = await app.code(browser, email)
  const { token } = await app.link(app.browser(), "/auth/reset-password", email)
  await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
  expect(codeOf(await finish(browser, code))).toEqual(NO)
})

test("codes are counted by who asks and by inbox, and one stranger leaves some for the owner", async () => {
  const { email } = await app.member()
  const ask = (browser: ReturnType<App["browser"]>) => browser.post("/auth/sign-in/code", { email }).then(codeOf)
  const stranger = app.browser()
  for (let i = 0; i < 5; i++) expect(await ask(stranger)).toEqual([200, undefined])
  expect(await ask(stranger)).toEqual([429, "too_many_requests"])
  while (app.mail.mails.filter((mail) => mail.to === email && mail.subject.includes("code")).length < 5) await Bun.sleep(10)
  const owner = app.browser()
  expect((await finish(owner, await app.code(owner, email))).status).toBe(200)
  const third = app.browser()
  for (let i = 0; i < 4; i++) expect(await ask(third)).toEqual([200, undefined])
  expect(await ask(third)).toEqual([429, "too_many_requests"])
})

test("tries with made-up cookies count for the address", async () => {
  const browser = app.browser()
  await app.db`INSERT INTO auth_limit (key, count, resets_at) VALUES (${`sign_in_address:${browser.address}`}, 99, ${now() + 600})`
  const statuses = []
  for (const letter of ["x", "y", "z"]) {
    browser.jar.set("auth_code", letter.repeat(43))
    statuses.push((await finish(browser, "12345678")).status)
  }
  expect(statuses).toEqual([400, 429, 429])
})

describe("an account that a provider made", () => {
  test("opens with a code, keeps its provider, and tells the owner about it", async () => {
    const [email, google] = [newEmail(), app.browser()]
    await app.through(google, ANY, { id: newId(), email, name: "Ana Cole" })
    const browser = app.browser()
    const since = app.mail.mails.length
    expect((await finish(browser, await app.code(browser, email))).body.user.providers).toEqual([ANY])
    expect((await app.mail.wait(email, since, (mail) => mail.text.includes(called(ANY)))).text).toContain("can still open this account")
    expect((await google.user())?.email).toBe(email)
    // A password still takes a link, which puts everyone else out.
    expect(codeOf(await browser.post("/auth/password", { password: PASSWORD }))).toEqual([403, "confirm_email"])
    expect(codeOf(await browser.delete(`/auth/providers/${ANY}`))).toEqual([409, "last_way_in"])
  })
})

test("a code is a way in: what was linked later can go", async () => {
  const [email, browser] = [newEmail(), app.browser()]
  await finish(browser, await app.code(browser, email))
  await app.through(browser, ONE, { id: newId(), email: null }, { link: true })
  expect((await browser.delete(`/auth/providers/${ONE}`)).status).toBe(200)
  expect((await finish(browser, await app.code(browser, email))).body.user).toMatchObject({ email, providers: [] })
})

test("the password is no provider: it can't be unlinked", async () => {
  const { browser, email } = await app.member()
  expect(codeOf(await browser.delete("/auth/providers/password"))).toEqual([404, "not_found"])
  expect((await app.browser().signIn(email)).status).toBe(200)
})

test("the tables refuse a password without a hash, a provider with one, and a second password", async () => {
  const { id } = await app.member()
  const add = (provider: string, key: string, hash: string | null) =>
    app.db`INSERT INTO auth_account (provider, provider_user_id, user_id, password_hash, created_at) VALUES (${provider}, ${key}, ${id}, ${hash}, ${now()})`.then(() => "taken", () => "refused")
  expect(await add(ONE, newId(), "a hash")).toBe("refused")
  expect(await add("password", newId(), "a hash")).toBe("refused")
  expect(await add("password", id, "a hash")).toBe("refused")
  await app.db`DELETE FROM auth_account WHERE user_id = ${id}`
  expect(await add("password", id, null)).toBe("refused")
})

describe.skipIf(onlyRunning)("with other settings", () => {
  test("a code proves an address nobody proved, and puts out whoever typed it", async () => {
    const fresh = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const [email, squatter] = [newEmail(), fresh.browser()]
    await squatter.post("/auth/sign-up", { email, password: PASSWORD })
    const google = { id: newId(), email: newEmail() }
    await fresh.through(squatter, ANY, google, { link: true })
    const owner = fresh.browser()
    const code = await fresh.code(owner, email)
    const since = fresh.mail.mails.length
    expect((await finish(owner, code)).body.user).toMatchObject({ email, email_confirmed: true, has_password: false, providers: [] })
    expect(await squatter.user()).toBeNull()
    expect((await fresh.browser().signIn(email)).status).toBe(401)
    expect((await fresh.mail.wait(email, since)).text).toContain(`the old password and ${called(ANY)} taken out`)
    // It doesn't link itself again, even when it brings this address now.
    const back = await fresh.through(fresh.browser(), ANY, { ...google, email })
    expect(back.headers.get("location")).toContain("error=account_exists")
    // It is proven from the inbox now, so a password needs no link.
    expect((await owner.post("/auth/password", { password: OTHER_PASSWORD })).status).toBe(200)
  })

  test("without a key there are no codes", async () => {
    const fresh = await startApp({ AUTH_CODE_KEY: undefined })
    expect((await fresh.browser().get("/auth/methods")).body.code).toBe(false)
    for (const path of ["/auth/sign-in/code", "/auth/sign-in/code/finish"])
      expect(codeOf(await fresh.browser().post(path, { email: newEmail(), code: "12345678" }))).toEqual([404, "method_off"])
  })

  test("a key that is too short, or has no mail to go with it, stops the server", async () => {
    const short = await tryToStart({ AUTH_CODE_KEY: "c2hvcnQ=" })
    expect([short.code === null, short.output.includes("AUTH_CODE_KEY"), short.output.includes("c2hvcnQ=")]).toEqual([false, true, false])
    const lonely = await tryToStart({ AUTH_CONFIRM_EMAIL: "off", SMTP_HOST: undefined, SMTP_FROM: undefined, SMTP_PORT: undefined, SMTP_TLS: undefined })
    expect([lonely.code === null, lonely.output.includes("SMTP_HOST")]).toEqual([false, true])
  })
})
