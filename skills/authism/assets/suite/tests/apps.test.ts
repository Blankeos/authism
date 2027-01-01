import { describe, expect, test } from "../lib/check"
import { type Answer, APP_LINK, APP_SCHEME, NO_PROVIDERS, OTHER_PASSWORD, PASSWORD, linkIn, newEmail, newId, now, onlyRunning, startApp, tryToStart } from "../lib/harness"
import { codeIn } from "../lib/mail"
import { ANY, ONE, TWO, called, need } from "../lib/providers"

const app = await startApp()
const codeOf = (answer: Answer) => (answer.status === 200 ? 200 : answer.body?.error?.code)
const trade = (phone: ReturnType<typeof app.phone>, code: string | null, code_verifier: string) => phone.post("/auth/sign-in/token", { code, code_verifier })
/** A phone whose person is signed in, with this provider's account. */
async function signedIn(person = { id: newId(), email: newEmail() }, provider = ANY) {
  const phone = app.phone()
  const { code, verifier } = await phone.through(provider, person)
  const done = await trade(phone, code, verifier)
  if (done.status !== 200) throw new Error(`The app was not let in: ${done.text}`)
  return { phone, person, id: done.body.user.id as string }
}

describe("signing in through the phone's browser", () => {
  test("the app gets a code, trades it for its token, and the browser stays signed out", async () => {
    for (const redirect_url of [APP_LINK, APP_SCHEME]) {
      const phone = app.phone()
      const person = { id: newId(), email: newEmail() }
      const { back, code, verifier } = await phone.through(ANY, person, { redirect_url })
      expect(back).toBe(`${redirect_url}?code=${code}`)
      expect(await phone.browser.user()).toBeNull()
      expect(phone.browser.token).toBeUndefined()
      const [row] = await app.db`SELECT * FROM auth_token WHERE purpose = 'app_sign_in' ORDER BY created_at DESC`
      expect(JSON.stringify(row)).not.toContain(code!)
      expect(row.expires_at - now()).toBeLessThanOrEqual(60)
      const done = await trade(phone, code, verifier)
      expect(done.body).toMatchObject({ user: { email: person.email, providers: [ANY] }, session: { current: true }, token: expect.stringMatching(/^[\w-]{43}$/) })
      expect((await phone.user()).email).toBe(person.email)
      expect((await app.sessions(done.body.user.id)).map((one: any) => one.provider)).toEqual([ANY])
    }
  })

  test("someone signed in in that browser stays who they are", async () => {
    const { browser, email } = await app.member()
    const phone = app.phone()
    phone.browser = browser
    const { code } = await phone.through(ANY, { id: newId(), email: newEmail() })
    expect(code).not.toBeNull()
    expect((await browser.user()).email).toBe(email)
  })

  /** Almost this address. Built from its parts, so that each is another one, whatever the address is. */
  const near = (address: string) => {
    const [, scheme = "", slashes = "", host = "", path = ""] = /^([^:]+):(\/\/)?([^/]*)(.*)$/.exec(address)!
    const other = slashes
      ? [`http://${host}${path}`, `https://x@${host}${path}`, `https://${host}.evil.example${path}`, `https://evil.${host}${path}`, `https://${host.replace(".", "x")}${path}`, `https://${host.replace(/:.*/, "")}:444${path}`]
      : [`${scheme}x:${path}`, `x${scheme}:${path}`, `${scheme.replace(".", "x")}:${path}`, `${scheme}:/${path}`, `${scheme}://evil.example${path}`]
    return [...other, `${address}/`, `${address}/more`, `${address}?a=1`, `${address}#a`, ` ${address}`, address.slice(0, -1), address.toUpperCase()]
  }

  test("only an address that is on the list, letter by letter", async () => {
    const real = [APP_LINK, APP_SCHEME]
    const wrong = ["https://evil.example/", real.join(", "), "*", "", ...real.flatMap(near)]
    if (wrong.some((one) => real.includes(one))) throw new Error("The test is wrong: it took a real address for a near one")
    const phone = app.phone()
    const { challenge } = phone.secret()
    for (const redirect_url of wrong) {
      const answer = await phone.open(ANY, { redirect_url, code_challenge: challenge })
      expect([redirect_url, answer.status, codeOf(answer)]).toEqual([redirect_url, 400, "invalid_request"])
      expect(codeOf(await phone.open(ANY, { redirect_url, code_challenge: challenge }, true))).toBe("invalid_request")
    }
  })

  test("an app must bring a challenge of the right kind, and a page none", async () => {
    const phone = app.phone()
    const { challenge } = phone.secret()
    const queries: Record<string, string>[] = [{}, { code_challenge: "" }, { code_challenge: "short" }, { code_challenge: `${challenge}=` }, { code_challenge: challenge, code_challenge_method: "plain" }]
    for (const query of queries) expect(codeOf(await phone.open(ANY, { redirect_url: APP_LINK, ...query }))).toBe("invalid_request")
    expect(codeOf(await phone.open(ANY, { redirect_url: "/inbox", code_challenge: challenge }))).toBe("invalid_request")
    expect(codeOf(await phone.open(ANY, { redirect_url: "/inbox" }, true))).toBe("invalid_request")
  })

  test("the phone's browser may say it comes from another site, and reading ahead still sets off nothing", async () => {
    const phone = app.phone()
    const query = { redirect_url: APP_LINK, code_challenge: phone.secret().challenge }
    expect((await phone.open(ANY, query, false, { "sec-fetch-site": "cross-site" })).headers.get("location")).toStartWith(app.providers.url)
    expect((await phone.open(ANY, query, false, { "sec-purpose": "prefetch" })).status).toBe(404)
    // Only for an address on the list. With any other it is a link like all others.
    const unknown = await phone.open(ANY, { ...query, redirect_url: "https://evil.example/a" }, false, { "sec-fetch-site": "cross-site" })
    expect(new URL(unknown.headers.get("location")!, app.origin).href).toBe(`${app.origin}/sign-in`)
  })

  test("the code is nothing without its verifier, and a wrong one uses nothing up", async () => {
    const [phone, thief] = [app.phone(), app.phone()]
    const { code, verifier } = await phone.through(ANY)
    const theirs = await thief.through(ANY, { id: newId(), email: newEmail() })
    for (const wrong of [theirs.verifier, phone.secret().challenge, `${verifier}A`]) expect(codeOf(await trade(thief, code, wrong))).toBe("invalid_code")
    // And their code is no use to this app, which only knows its own verifier.
    expect(codeOf(await trade(phone, theirs.code, verifier))).toBe("invalid_code")
    for (const bad of ["", "short", `${verifier}é`, "a".repeat(129)]) expect(codeOf(await trade(thief, code, bad))).toBe("invalid_request")
    expect(codeOf(await thief.post("/auth/sign-in/token", { code }))).toBe("invalid_request")
    expect(codeOf(await trade(phone, code, verifier))).toBe(200)
  })

  test("it works once, also when asked many times at once, and for a minute", async () => {
    const phone = app.phone()
    const first = await phone.through(ANY, { id: newId(), email: newEmail() })
    const answers = await Promise.all(Array.from({ length: 6 }, () => trade(app.phone(), first.code, first.verifier)))
    expect(answers.map(codeOf).sort()).toEqual([200, ...Array(5).fill("invalid_code")])
    const second = await phone.through(ANY, { id: newId(), email: newEmail() })
    await app.db`UPDATE auth_token SET expires_at = ${now() - 1} WHERE purpose = 'app_sign_in'`
    expect(codeOf(await trade(phone, second.code, second.verifier))).toBe("invalid_code")
  })

  test("a code, a link and a session are three things", async () => {
    const { email, id } = await app.member()
    const phone = app.phone()
    const { code, verifier } = await phone.through(ANY, { id: newId(), email: newEmail() })
    expect(codeOf(await phone.post("/auth/link", { token: code }))).toBe("invalid_token")
    expect(codeOf(await phone.post("/auth/reset-password/finish", { token: code, password: OTHER_PASSWORD }))).toBe("invalid_token")
    const { token } = await app.link(app.browser(), "/auth/reset-password", email)
    expect(codeOf(await trade(phone, token, verifier))).toBe("invalid_code")
    phone.token = code!
    expect(await phone.user()).toBeNull()
    expect(await app.sessions(id)).toHaveLength(1)
  })

  test("signing out everywhere, a reset and deleting the account end a code on its way", async () => {
    for (const end of [
      async ({ phone }: Awaited<ReturnType<typeof signedIn>>) => void (await phone.delete("/auth/sessions")),
      async ({ person }: Awaited<ReturnType<typeof signedIn>>) => {
        const { token } = await app.link(app.browser(), "/auth/reset-password", person.email)
        await app.browser().post("/auth/reset-password/finish", { token, password: PASSWORD })
      },
      async ({ phone }: Awaited<ReturnType<typeof signedIn>>) => void (await phone.delete("/auth/user")),
    ]) {
      const one = await signedIn()
      const other = app.phone()
      const { code, verifier } = await other.through(ANY, one.person)
      await end(one)
      expect(codeOf(await trade(other, code, verifier))).toBe("invalid_code")
    }
  })

  test("what goes wrong comes back to the app, as one of the fixed codes", async () => {
    const phone = app.phone()
    const start = await phone.open("google", { redirect_url: APP_LINK, code_challenge: phone.secret().challenge })
    const state = new URL(start.headers.get("location")!).searchParams.get("state")
    const back = await phone.browser.visit(`/auth/sign-in/google/callback?error=access_denied&error_description=hello&state=${state}`)
    expect(back.headers.get("location")).toBe(`${APP_LINK}?error=sign_in_cancelled`)
    const { email } = await app.member()
    expect((await phone.through("gitlab", { id: newId(), email, verified: false })).error).toBe("account_exists")
    await app.db`INSERT INTO auth_limit (key, count, resets_at) VALUES (${`start_address:${phone.browser.address}`}, 60, ${now() + 600}) ON CONFLICT (key) DO UPDATE SET count = 60`
    const full = await phone.open("google", { redirect_url: APP_SCHEME, code_challenge: phone.secret().challenge })
    expect(full.headers.get("location")).toBe(`${APP_SCHEME}?error=too_many_requests`)
  })
})

describe("an app's own requests", () => {
  test("everything works without a browser: signing up, in, with a code, resetting and changing", async () => {
    const [phone, email] = [app.phone(), newEmail()]
    let since = app.mail.mails.length
    await phone.post("/auth/sign-up", { email })
    const signUp = linkIn(await app.mail.wait(email, since))!
    expect(codeOf(await phone.post("/auth/sign-up/finish", { token: signUp.token, password: PASSWORD }))).toBe(200)
    expect((await phone.user()).email).toBe(email)
    const old = phone.token

    // Another password ends every session, and the app gets the new token.
    expect(codeOf(await phone.post("/auth/password", { password: OTHER_PASSWORD }))).toBe(200)
    expect(phone.token).not.toBe(old)
    expect((await phone.user()).email).toBe(email)
    expect(await Object.assign(app.phone(), { token: old }).user()).toBeNull()

    const other = app.phone()
    expect(codeOf(await other.signIn(email, OTHER_PASSWORD))).toBe(200)
    expect(codeOf(await app.phone().signIn(email, PASSWORD))).toBe("invalid_credentials")

    const third = app.phone()
    since = app.mail.mails.length
    const { request } = (await third.post("/auth/sign-in/code", { email })).body
    // The notice about the new password may come late.
    const code = codeIn(await app.mail.wait(email, since, (mail) => codeIn(mail) !== null))!
    app.secret(request)
    expect(codeOf(await third.post("/auth/sign-in/code/finish", { code }))).toBe("invalid_request")
    expect(codeOf(await third.post("/auth/sign-in/code/finish", { code, request: crypto.randomUUID() }))).toBe("invalid_code")
    // A browser has only its cookie: what it says about the request counts for nothing.
    expect(codeOf(await app.browser().post("/auth/sign-in/code/finish", { code, request }))).toBe("invalid_code")
    expect(codeOf(await third.post("/auth/sign-in/code/finish", { code, request }))).toBe(200)

    const newer = newEmail("newer")
    since = app.mail.mails.length
    await third.post("/auth/email", { email: newer })
    const change = linkIn(await app.mail.wait(newer, since))!
    expect(codeOf(await third.post("/auth/email/finish", { token: change.token }))).toBe(200)
    expect((await third.user()).email).toBe(newer)
    expect(await other.user()).toBeNull()

    expect((await third.post("/auth/token")).status).toBe(200)
    expect((await third.get("/auth/sessions")).body.sessions).toHaveLength(1)
    const gone = third.token
    expect(codeOf(await third.post("/auth/sign-out"))).toBe(200)
    expect(await Object.assign(app.phone(), { token: gone }).user()).toBeNull()
  })

  test("a page never sees a token, and can't pass for an app", async () => {
    const { browser, email, password } = await app.member()
    for (const answer of [
      await app.browser().signIn(email, password), await browser.post("/auth/password", { password }), await browser.get("/auth"), await browser.get("/auth/sessions"),
      await app.browser().post("/auth/sign-in/code", { email }),
    ]) {
      expect(answer.status).toBe(200)
      expect(Object.keys(answer.body)).not.toContain("token")
      expect(Object.keys(answer.body)).not.toContain("request")
      expect(answer.text).not.toContain(browser.token!)
    }
    // A script may add headers of ours, but can't take the browser's away.
    const { origin } = app
    for (const own of [{ origin, "sec-fetch-site": undefined }, { origin: undefined, "sec-fetch-site": "same-origin" }, { origin: undefined, "sec-fetch-site": "none" }] as Record<string, string | undefined>[])
      for (const claim of [{ "auth-client": "app" }, { authorization: `Bearer ${browser.token}` }]) {
        const answer = await browser.send("POST", "/auth/sign-in", { json: { email, password }, headers: { ...own, ...claim } })
        expect([own, claim, codeOf(answer), answer.cookies]).toEqual([own, claim, "cross_site", []])
      }
    expect(codeOf(await browser.post("/auth/sign-in/token", { code: "x", code_verifier: "x".repeat(43) }))).toBe("invalid_request")
  })

  test("with a token and a cookie only the token counts", async () => {
    const [one, two] = [await app.member(), await signedIn()]
    const cookie = `${[...one.browser.jar.keys()][0]}=${one.browser.token}`
    const ask = (authorization: string) => app.phone().send("GET", "/auth", { headers: { cookie, authorization } })
    expect((await ask(`Bearer ${two.phone.token}`)).body.user.id).toBe(two.id)
    expect((await ask(`bearer ${two.phone.token}`)).body.user.id).toBe(two.id)
    for (const bad of ["Bearer", "Bearer x", `Bearer ${"A".repeat(43)}`, `Bearer ${two.phone.token} x`]) expect((await ask(bad)).body.user).toBeNull()
    const plain = { origin: undefined, "sec-fetch-site": undefined }
    expect((await one.browser.send("GET", "/auth", { headers: { ...plain, "auth-client": "app" } })).body.user).toBeNull()
    // Signing out with the app's token leaves the cookie's session alone.
    expect(codeOf(await two.phone.send("POST", "/auth/sign-out", { json: {}, headers: { cookie } }))).toBe(200)
    expect((await one.browser.user()).id).toBe(one.id)
    // A password in front of the whole site is no token.
    expect((await one.browser.send("GET", "/auth", { headers: { authorization: "Basic YTpi" } })).body.user.id).toBe(one.id)
  })

  test("a session of the app ends like any other", async () => {
    const { phone, person, id } = await signedIn()
    const second = app.phone()
    const { code, verifier } = await second.through(ANY, person)
    await trade(second, code, verifier)
    const [{ id: session }] = (await phone.get("/auth/sessions")).body.sessions.filter((one: any) => !one.current)
    expect(codeOf(await phone.delete(`/auth/sessions/${session}`))).toBe(200)
    expect(await second.user()).toBeNull()
    await app.age(id, 660)
    expect(codeOf(await phone.delete("/auth/user"))).toBe("sign_in_again")
    await app.db`UPDATE auth_session SET last_used_at = last_used_at - 7200, expires_at = ${now() + 60} WHERE user_id = ${id}`
    expect((await phone.user()).id).toBe(id)
    expect(Number((await app.sessions(id))[0].expires_at)).toBeGreaterThan(now() + 86400)
    expect(codeOf(await phone.delete("/auth/sessions"))).toBe(200)
    expect(await phone.user()).toBeNull()
  })
})

describe("linking from an app", () => {
  const link = (phone: ReturnType<typeof app.phone>, code: string | null, code_verifier: string, provider = ONE) => phone.post(`/auth/providers/${provider}/finish`, { code, code_verifier })

  test("the browser finds out who it is, and the app links it", async () => {
    need(TWO)
    const { phone, person } = await signedIn(undefined, TWO)
    const github = { id: newId(), email: newEmail() }
    const { code, verifier } = await phone.through(ONE, github, { link: true })
    expect((await phone.user()).providers).toEqual([TWO])
    const since = app.mail.mails.length
    expect(codeOf(await link(phone, code, verifier))).toBe(200)
    expect((await phone.user()).providers).toEqual([ONE, TWO].sort())
    await app.mail.wait(person.email, since, (mail) => mail.text.includes(called(ONE)))
    expect(codeOf(await link(phone, code, verifier))).toBe("invalid_code")
    // Unlinking gives this session another token, which the app gets.
    const old = phone.token
    expect(codeOf(await phone.delete(`/auth/providers/${ONE}`))).toBe(200)
    expect(phone.token).not.toBe(old)
    expect((await phone.user()).providers).toEqual([TWO])
    expect(await Object.assign(app.phone(), { token: old }).user()).toBeNull()
  })

  test("nobody is linked to someone else's account by opening a link", async () => {
    need(TWO)
    const [thief, victim] = [await signedIn(undefined, TWO), await signedIn(undefined, TWO)]
    const theirs = thief.phone.secret()
    // The thief starts it, and the victim's browser goes there and back.
    const start = await victim.phone.open(ONE, { redirect_url: APP_LINK, code_challenge: theirs.challenge }, true, { "sec-fetch-site": "cross-site" })
    const person = { id: newId(), email: newEmail() }
    const back = await victim.phone.browser.visit(app.providers.approve(start.headers.get("location")!, person))
    const code = new URL(back.headers.get("location")!).searchParams.get("code")
    // Only the victim's app gets the code, and it never made that challenge.
    expect(codeOf(await link(victim.phone, code, victim.phone.secret().verifier))).toBe("invalid_code")
    for (const one of [thief, victim]) expect((await one.phone.user()).providers).toEqual([TWO])
  })

  test("a code for linking signs nobody in, and one for signing in links nothing", async () => {
    need(TWO)
    const { phone } = await signedIn(undefined, TWO)
    const known = { id: newId(), email: newEmail() }
    const other = await signedIn(undefined, TWO)
    // It opens an account already, so whoever looks only at the provider's account would let them in.
    const before = await other.phone.through(ONE, known, { link: true })
    expect(codeOf(await link(other.phone, before.code, before.verifier))).toBe(200)
    const first = await other.phone.through(ONE, known, { link: true })
    expect(codeOf(await trade(app.phone(), first.code, first.verifier))).toBe("invalid_code")
    expect(codeOf(await link(other.phone, first.code, first.verifier, TWO))).toBe("invalid_code")
    expect(codeOf(await link(app.phone(), first.code, first.verifier))).toBe("signed_out")
    expect(codeOf(await link(other.phone, first.code, first.verifier))).toBe(200)
    const second = await phone.through(ONE, { id: newId(), email: newEmail() })
    expect(codeOf(await link(phone, second.code, second.verifier))).toBe("invalid_code")
    // Theirs already, and a sign-in from ten minutes ago.
    const third = await phone.through(ONE, known, { link: true })
    expect(codeOf(await link(phone, third.code, third.verifier))).toBe("already_linked")
    await app.age(other.id, 660)
    const fourth = await other.phone.through(ONE, known, { link: true })
    expect(codeOf(await link(other.phone, fourth.code, fourth.verifier))).toBe("sign_in_again")
    // The way for pages needs the browser's cookie, which an app's browser has not.
    expect(codeOf(await phone.post(`/auth/providers/${ONE}`, { redirect_url: "/" }))).toBe("invalid_request")
    expect(codeOf(await (await app.member()).browser.post(`/auth/providers/${ONE}/finish`, { code: first.code, code_verifier: first.verifier }))).toBe("invalid_request")
  })
})

test("a visit for an app leaves a page's own visit alone, and only a browser makes one", async () => {
  const phone = app.phone()
  const { url } = await phone.browser.leave(ANY)
  // Any site could make this happen in the meantime.
  const theirs = await phone.open(ANY, { redirect_url: APP_LINK, code_challenge: phone.secret().challenge }, false, { "sec-fetch-site": "cross-site" })
  const back = app.providers.approve(theirs.headers.get("location")!, { id: newId(), email: newEmail() })
  expect((await phone.browser.visit(back)).headers.get("location")).toStartWith(`${APP_LINK}?code=`)
  // One that is over ends neither the page's visit nor the app's next one.
  const next = await phone.open(ANY, { redirect_url: APP_LINK, code_challenge: phone.secret().challenge })
  expect((await phone.browser.visit(back)).headers.get("location")).toEndWith("/sign-in?error=sign_in_expired")
  expect((await phone.browser.visit(app.providers.approve(next.headers.get("location")!, { id: newId(), email: newEmail() }))).headers.get("location")).toStartWith(`${APP_LINK}?code=`)
  const email = newEmail()
  await phone.browser.visit(app.providers.approve(url, { id: newId(), email }))
  expect((await phone.browser.user()).email).toBe(email)
  const query = new URLSearchParams({ redirect_url: APP_LINK, code_challenge: phone.secret().challenge })
  for (const path of [`/auth/sign-in/${ANY}?${query}`, `/auth/providers/${ANY}?${query}`, `/auth/sign-in/${ANY}/callback?state=x`]) expect(codeOf(await phone.get(path))).toBe("invalid_request")
})

test.skipIf(onlyRunning)("a dangerous or careless app address stops the server", async () => {
  const bad = ["*", "com.example.app:/*", "http://app.example.com/a", "https://app.example.com", "https://*.example.com/a", "https://a@example.com/a", "https://app.example.com/a?b=1", "com.example.app:/a#b", "com.example.app", "javascript:/alert(1)", "file:///a", "intent://a", "myapp://auth", "com.Example.app:/a", "com.example.app:/a b", "https://phone.example.com:99999/a"]
  await Promise.all(bad.map(async (value) => {
    const { code, output } = await tryToStart({ AUTH_APP_URLS: `com.example.fine:/a,${value}` })
    expect([value, code === null, output.includes("AUTH_APP_URLS")]).toEqual([value, false, true])
  }))
  // On the site itself, a script in one of its pages could read the code.
  const https = { ...NO_PROVIDERS, AUTH_URL: "https://app.example.com" }
  // Also when the same place is written in another way.
  await Promise.all([["", ""], ["", ":443"], ["", ":0443"], ["", "."], [".", ""]].map(async ([ours, theirs]) => {
    const same = await tryToStart({ ...https, AUTH_URL: `${https.AUTH_URL}${ours}`, AUTH_APP_URLS: `https://app.example.com${theirs}/phone` })
    expect([ours, theirs, same.code === null, same.output.includes("AUTH_APP_URLS")]).toEqual([ours, theirs, false, true])
  }))
  expect((await tryToStart({ ...https, AUTH_APP_URLS: "https://phone.example.com/a" })).code).toBeNull()
  const none = await startApp({ AUTH_APP_URLS: undefined })
  const phone = none.phone()
  expect(codeOf(await phone.open(ANY, { redirect_url: APP_LINK, code_challenge: phone.secret().challenge }))).toBe("invalid_request")
})
