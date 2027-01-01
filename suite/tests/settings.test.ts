import { describe, expect, test } from "../lib/check"
import { NO_PROVIDERS, PASSWORD, linkIn, newEmail, onlyRunning, startApp, tryToStart } from "../lib/harness"
import { ALL, PROVIDERS, clientOf, need, providerSettings } from "../lib/providers"

/** An app on https, where pretend providers are not allowed. */
const HTTPS = { AUTH_URL: "https://app.example.com", AUTH_TEST_PROVIDERS: undefined }

describe.skipIf(onlyRunning)("settings", () => {
  test("half a setting, or a dangerous one, stops the server and is named", async () => {
    const wrong: [string, Record<string, string | undefined>][] = [
      ["DATABASE_URL", { DATABASE_URL: undefined }],
      ["DATABASE_URL", { DATABASE_URL: "postgres://app:google-secret-0123456789/x@127.0.0.1:1/app" }],
      ["DATABASE_URL", { DATABASE_URL: "postgres://app:5432/google-secret-0123456789@127.0.0.1:1/app" }],
      ["AUTH_URL", { AUTH_URL: undefined }],
      ["AUTH_URL", { AUTH_URL: "http://app.example.com" }],
      ["AUTH_URL", { AUTH_URL: "https://app.example.com/app" }],
      ["AUTH_URL", { AUTH_URL: "app.example.com" }],
      ["AUTH_URL", { ...HTTPS, AUTH_URL: "https://App.example.com" }],
      ["AUTH_URL", { ...HTTPS, AUTH_URL: "https://app.example.com:443" }],
      ["GOOGLE_CLIENT_SECRET", { GOOGLE_CLIENT_SECRET: "" }],
      ["GITHUB_CLIENT_ID", { GITHUB_CLIENT_ID: undefined }],
      ["SMTP_FROM", { SMTP_FROM: undefined }],
      ["SMTP_HOST", { SMTP_HOST: undefined }],
      ["AUTH_CONFIRM_EMAIL=off", { SMTP_HOST: undefined, SMTP_FROM: undefined }],
      ["SMTP_HOST", { AUTH_CONFIRM_EMAIL: "off", SMTP_HOST: undefined, SMTP_FROM: undefined, AUTH_CODE_KEY: undefined }],
      ["AUTH_CONFIRM_EMAIL", { AUTH_CONFIRM_EMAIL: "no" }],
      ["AUTH_CONFIRM_EMAIL", { AUTH_CONFIRM_EMAIL: "terminal", ...HTTPS, SMTP_HOST: undefined, SMTP_FROM: undefined }],
      ["SMTP_PASSWORD", { SMTP_USER: "someone" }],
      ["SMTP_TLS", { SMTP_HOST: "smtp.example.com" }],
      ["SMTP_TLS", { SMTP_TLS: "maybe" }],
      ["AUTH_LINK_BY_EMAIL", { AUTH_LINK_BY_EMAIL: "yes" }],
      ["COGNITO_DOMAIN", { COGNITO_DOMAIN: undefined }],
      ["COGNITO_DOMAIN", { COGNITO_DOMAIN: "evil.example/?x=" }],
      ["APPLE_PRIVATE_KEY", { APPLE_PRIVATE_KEY: "google-secret-0123456789" }],
      ["MICROSOFT_TENANT", { MICROSOFT_TENANT: "acme.example.com" }],
      ["OIDC_ISSUER", { OIDC_ISSUER: "http://id.example.com" }],
      ["OIDC_NAME", { OIDC_NAME: "Example\r\nBcc: x@evil.example" }],
      ["AUTH_TEST_PROVIDERS", { AUTH_TEST_PROVIDERS: "https://evil.example" }],
      ["AUTH_TEST_PROVIDERS", { AUTH_TEST_PROVIDERS: "http://127.0.0.1.evil.example" }],
      ["AUTH_TEST_PROVIDERS", { ...HTTPS, AUTH_TEST_PROVIDERS: "http://127.0.0.1:1" }],
      ["AUTH_TRUSTED_PROXIES", { AUTH_TRUSTED_PROXIES: "yes" }],
      ["AUTH_TOKEN_KEY", { AUTH_TOKEN_KEY: "c2hvcnQ=" }],
      ["AUTH_TOKEN_AUDIENCE", { AUTH_TOKEN_AUDIENCE: undefined }],
    ]
    const secrets = Object.keys(PROVIDERS).map((name) => clientOf(name).secret)
    // What an app says about a provider it doesn't have is nothing.
    const theirs = new Set(Object.keys(providerSettings("", ALL)).filter((name) => name !== "AUTH_TEST_PROVIDERS" && !(name in providerSettings(""))))
    const asked = wrong.filter(([, changes]) => !Object.keys(changes).some((name) => theirs.has(name)))
    const results = await inTurns(asked, 4, async ([name, changes]) => ({ name, changes, ...(await tryToStart(changes)) }))
    for (const { name, changes, code, output } of results) {
      expect([changes, code === null ? "kept running" : code === 0 ? "ended quietly" : "refused"]).toEqual([changes, "refused"])
      expect(output).toContain(name)
      expect(secrets.filter((secret) => output.includes(secret))).toEqual([])
      expect(output).not.toContain("c2hvcnQ=")
    }
  })

  test("spaces around a value are not part of it", async () => {
    need("github")
    const app = await startApp({ AUTH_CONFIRM_EMAIL: " on ", GITHUB_CLIENT_SECRET: ` ${clientOf("github").secret}\t`, AUTH_LINK_BY_EMAIL: " " })
    const browser = app.browser()
    await app.through(browser, "github", { email: newEmail() })
    expect(await browser.user()).not.toBeNull()
  })

  test("over https the cookies are locked to this one address", async () => {
    const app = await startApp(HTTPS)
    const { browser, email } = await app.member()
    const answer = await browser.signIn(email)
    const cookie = answer.cookies.find((c) => c.value)!
    expect(cookie.name).toBe("__Host-auth_session")
    expect(cookie.attributes).toMatchObject({ path: "/", secure: "", httponly: "", samesite: "Lax" })
    expect(cookie.attributes).not.toHaveProperty("domain")
    // The plain name, which another subdomain could plant, is not read.
    const planted = app.browser()
    planted.jar.set("auth_session", browser.token!)
    expect(await planted.user()).toBeNull()
    const start = await browser.leave("google")
    expect(start.cookies[0]).toMatchObject({ name: "__Host-auth_flow", attributes: { path: "/", secure: "", httponly: "" } })
    const asked = await browser.post("/auth/sign-in/code", { email })
    expect(asked.cookies[0]).toMatchObject({ name: "__Host-auth_code", attributes: { path: "/", secure: "", httponly: "", samesite: "Lax" } })
    const out = await browser.post("/auth/sign-out")
    expect(out.cookies[0]).toMatchObject({ name: "__Host-auth_session", attributes: { secure: "", path: "/" } })
  })

  test("without proxies X-Forwarded-For is ignored", async () => {
    const app = await startApp({ AUTH_TRUSTED_PROXIES: undefined })
    const { email, browser } = await app.member()
    expect((await browser.get("/auth")).body.session.ip).toBe("127.0.0.1")
    const statuses = []
    for (let i = 0; i < 6; i++) statuses.push((await app.browser().signIn(email, "not the right password")).status)
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
  })

  test("what is not set up is off, and says so", async () => {
    const app = await startApp({ ...NO_PROVIDERS, AUTH_TOKEN_KEY: undefined, AUTH_TOKEN_AUDIENCE: undefined })
    const browser = app.browser()
    expect((await browser.get("/auth/methods")).body).toMatchObject({ providers: [] })
    for (const provider of ["google", "github"]) {
      for (const link of [false, true]) {
        const answer = await browser.leave(provider, { link })
        expect([answer.status, answer.body.error.code]).toEqual([404, "method_off"])
      }
      expect((await browser.visit(`/auth/sign-in/${provider}/callback?code=x&state=y`)).body.error.code).toBe("method_off")
    }
    expect((await browser.get("/auth/keys")).status).toBe(404)
    expect((await browser.post("/auth/token")).status).toBe(404)
  })

  test("on your own machine, mail can go to the terminal", async () => {
    const app = await startApp({ AUTH_CONFIRM_EMAIL: "terminal", SMTP_HOST: undefined, SMTP_PORT: undefined, SMTP_TLS: undefined, SMTP_FROM: undefined })
    const browser = app.browser()
    expect((await browser.get("/auth/methods")).body).toMatchObject({ confirm_email: true, mail: true })
    await browser.post("/auth/sign-up", { email: newEmail() })
    let link = null
    for (let i = 0; i < 200 && !link; i++) {
      await Bun.sleep(10)
      link = linkIn({ to: "", subject: "", raw: "", html: "", text: app.output })
    }
    expect((await browser.post("/auth/sign-up/finish", { token: link!.token, password: PASSWORD })).status).toBe(200)
  })
})

async function inTurns<T, R>(items: T[], atOnce: number, work: (item: T) => Promise<R>) {
  const results: R[] = []
  const queue = [...items]
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) results.push(await work(item))
  }))
  return results
}
