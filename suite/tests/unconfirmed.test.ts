import { describe, expect, test } from "../lib/check"
import { type App, type Browser, NO_PROVIDERS, OTHER_PASSWORD, PASSWORD, linkIn, newEmail, newId, now, onlyRunning, startApp } from "../lib/harness"
import { ANY } from "../lib/providers"

const NO_MAIL = { SMTP_HOST: undefined, SMTP_PORT: undefined, SMTP_TLS: undefined, SMTP_FROM: undefined, AUTH_CODE_KEY: undefined }
const NOTHING = {
  ...NO_MAIL, AUTH_URL: undefined, AUTH_TRUSTED_PROXIES: undefined, AUTH_TOKEN_KEY: undefined, AUTH_TOKEN_AUDIENCE: undefined,
  ...NO_PROVIDERS,
}
const codeOf = (answer: { status: number; body: any }) => [answer.status, answer.body?.error?.code]
const errorIn = (answer: { headers: Headers }) => new URL(answer.headers.get("location")!, "http://localhost").searchParams.get("error")

async function signUp(app: App, email = newEmail(), browser: Browser = app.browser()) {
  const answer = await browser.post("/auth/sign-up", { email, password: PASSWORD })
  if (answer.status !== 200) throw new Error(`Could not sign up: ${answer.text}`)
  return { email, browser, id: answer.body.user.id as string, answer }
}

describe.skipIf(onlyRunning)("with email confirmation off", () => {
  test("a database and that one setting are enough to sign up and in", async () => {
    const app = await startApp({ ...NOTHING, AUTH_CONFIRM_EMAIL: "off" })
    await app.said("AUTH_CONFIRM_EMAIL")
    const planted = "p".repeat(43)
    const browser = app.browser()
    browser.jar.set("auth_session", planted)
    const { email, answer } = await signUp(app, undefined, browser)
    expect(answer.body.user).toMatchObject({ email, email_confirmed: false, has_password: true })
    expect(browser.token).not.toBe(planted)
    expect(await browser.user()).toMatchObject({ email, email_confirmed: false })
    expect((await app.browser().signIn(email)).body.user.email_confirmed).toBe(false)

    expect((await browser.get("/auth/methods")).body).toEqual({ confirm_email: false, mail: false, code: false, organizations: false, providers: [] })
    expect(codeOf(await browser.post("/auth/reset-password", { email }))).toEqual([404, "method_off"])
    expect(codeOf(await browser.post("/auth/email", { email: newEmail() }))).toEqual([404, "method_off"])
    // Said once, when it starts.
    expect(app.output.split("\n").filter((line) => line.includes("AUTH_CONFIRM_EMAIL"))).toHaveLength(1)
  })

  test("the rules for emails and passwords stay, and one address is one account", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const browser = app.browser()
    const ask = (body: object) => browser.post("/auth/sign-up", body).then(codeOf)
    const email = newEmail()
    expect(await ask({ email, password: "password1" })).toEqual([400, "weak_password"])
    expect(await ask({ email: "ana", password: PASSWORD })).toEqual([400, "invalid_email"])
    expect(await ask({ email })).toEqual([400, "invalid_request"])
    const answers = await Promise.all([email, email.toUpperCase(), email].map((e) => app.browser().post("/auth/sign-up", { email: e, password: PASSWORD })))
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409])
    expect(answers.find((a) => a.status === 409)!.body.error.code).toBe("email_taken")
  })

  test("one address can make twenty accounts an hour", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const browser = app.browser()
    await app.db`INSERT INTO auth_limit (key, count, resets_at) VALUES (${`sign_up_address:${browser.address}`}, 19, ${now() + 600})`
    await signUp(app, undefined, browser)
    expect(codeOf(await browser.post("/auth/sign-up", { email: newEmail(), password: PASSWORD }))).toEqual([429, "too_many_requests"])
  })

  test("a reset proves the inbox, and puts out whoever was there before", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email, browser: squatter } = await signUp(app)
    const google = { id: newId(), email: newEmail("squatter") }
    await app.through(squatter, ANY, google, { link: true })
    // An address nobody proved may be a stranger's: no notices.
    expect(await app.noMail(email)).toBe(true)

    const owner = app.browser()
    const { token } = await app.link(owner, "/auth/reset-password", email)
    expect((await owner.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect((await owner.signIn(email, OTHER_PASSWORD)).body.user).toMatchObject({ email_confirmed: true, providers: [] })
    expect(await squatter.user()).toBeNull()
    expect((await app.browser().signIn(email)).status).toBe(401)
    const back = app.browser()
    await app.through(back, ANY, google)
    expect((await back.user())?.email).toBe(google.email)
  })

  test("whoever took an address cannot kill the links its owner gets", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email, browser: squatter } = await signUp(app)
    await app.through(squatter, ANY, { id: newId(), email: newEmail() }, { link: true })
    const owner = app.browser()
    const { token } = await app.link(owner, "/auth/reset-password", email)
    expect((await squatter.post("/auth/password", { password: "a stone in the soup" })).status).toBe(200)
    expect((await squatter.delete(`/auth/providers/${ANY}`)).status).toBe(200)
    expect((await owner.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect(await squatter.user()).toBeNull()
  })

  test("nor by moving to another address and taking this one again", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email, browser: squatter } = await signUp(app)
    const change = await app.link(squatter, "/auth/email", newEmail("theirs"))
    const owner = app.browser()
    const { token } = await app.link(owner, "/auth/reset-password", email)
    expect((await squatter.post("/auth/email/finish", { token: change.token })).status).toBe(200)
    const again = await signUp(app, email)
    expect((await owner.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect(await again.browser.user()).toBeNull()
    // What they took along stays theirs, and out of the owner's reach.
    expect((await squatter.user()).email).not.toBe(email)
  })

  test("a reset somewhere else leaves the links of the address they left alone", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email, browser: squatter } = await signUp(app)
    const owner = app.browser()
    const { token } = await app.link(owner, "/auth/reset-password", email)
    const theirs = newEmail("squatter")
    const change = await app.link(squatter, "/auth/email", theirs)
    expect((await squatter.post("/auth/email/finish", { token: change.token })).status).toBe(200)
    const reset = await app.link(squatter, "/auth/reset-password", theirs)
    expect((await squatter.post("/auth/reset-password/finish", { token: reset.token, password: PASSWORD })).status).toBe(200)
    const again = await signUp(app, email)
    expect((await owner.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect(await again.browser.user()).toBeNull()
  })

  test("opening a link in a new inbox confirms that one", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email, browser } = await signUp(app)
    const next = newEmail()
    const { token } = await app.link(browser, "/auth/email", next)
    expect((await browser.post("/auth/email/finish", { token })).body.user).toMatchObject({ email: next, email_confirmed: true })
    expect(await app.noMail(email)).toBe(true)
  })
})

describe.skipIf(onlyRunning)("turning confirmation on later", () => {
  test("an account from before confirms at its next sign-in, and only the inbox can finish that", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off", ...NO_MAIL })
    const { email, browser: squatter } = await signUp(app)
    const google = { id: newId(), email: newEmail("squatter") }
    await app.through(squatter, ANY, google, { link: true })
    await app.restart({ AUTH_CONFIRM_EMAIL: "on", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(app.mail.port), SMTP_TLS: "none", SMTP_FROM: "app@example.com" })

    expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(401)
    const since = app.mail.mails.length
    const again = app.browser()
    const refused = await again.signIn(email)
    expect(codeOf(refused)).toEqual([403, "confirm_email"])
    expect(refused.cookies).toEqual([])
    const link = linkIn(await app.mail.wait(email, since))!
    app.secret(link.token)
    expect(errorIn(await app.through(again, ANY, google))).toBe("confirm_email")
    expect(await again.user()).toBeNull()

    // The real owner opens the mail. Knowing the old password is worth nothing after that.
    const owner = app.browser()
    expect((await owner.post("/auth/reset-password/finish", { token: link.token, password: OTHER_PASSWORD })).status).toBe(200)
    expect((await owner.signIn(email, OTHER_PASSWORD)).body.user).toMatchObject({ email_confirmed: true, providers: [] })
    expect((await app.browser().signIn(email)).status).toBe(401)
    expect(await squatter.user()).toBeNull()
  })

  test("a session from before cannot renew itself with a new password", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email, id, browser } = await signUp(app)
    await app.restart({ AUTH_CONFIRM_EMAIL: "on" })
    const since = app.mail.mails.length
    expect(codeOf(await browser.post("/auth/password", { password: OTHER_PASSWORD }))).toEqual([403, "confirm_email"])
    expect(linkIn(await app.mail.wait(email, since))).not.toBeNull()
    expect(await app.sessions(id)).toHaveLength(1)
    expect((await app.browser().signIn(email, OTHER_PASSWORD)).status).toBe(401)
  })

  test("signing up with an address someone else took leads to the account, and the answer tells no one", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email } = await signUp(app)
    await app.restart({ AUTH_CONFIRM_EMAIL: "on" })
    const owner = app.browser()
    // The same when someone adds it to the account they have.
    const { browser: elsewhere } = await app.member()
    expect((await app.link(elsewhere, "/auth/email", email)).page).toContain("/reset-password/finish")
    const [taken, free] = [await app.link(owner, "/auth/sign-up", email), await owner.post("/auth/sign-up", { email: newEmail() })]
    expect(free.body).toEqual({ ok: true })
    expect((await owner.post("/auth/reset-password/finish", { token: taken.token, password: OTHER_PASSWORD })).status).toBe(200)
    expect((await owner.signIn(email, OTHER_PASSWORD)).status).toBe(200)
  })
})

describe.skipIf(onlyRunning).each(["off", "on"])("a provider with an address someone took, confirmation %s", (mode) => {
  test("never opens or joins that account", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "off" })
    const { email, id, browser: squatter } = await signUp(app)
    if (mode === "on") await app.restart({ AUTH_CONFIRM_EMAIL: "on" })
    for (const [provider, more] of [["google", { set: { "claims.hd": "example.com" } }], ["github", {}]] as const) {
      const owner = app.browser()
      expect(errorIn(await app.through(owner, provider, { id: newId(), email, ...more }))).toBe("account_exists")
      expect(await owner.user()).toBeNull()
    }
    expect(await app.db`SELECT * FROM auth_account WHERE provider <> 'password' AND user_id = ${id}`).toHaveLength(0)
    expect(await squatter.user()).toMatchObject({ id, email_confirmed: false })
  })
})
