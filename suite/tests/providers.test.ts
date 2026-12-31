import { describe, expect, test } from "bun:test"
import { type Answer, PASSWORD, newEmail, newId, now, onlyRunning, startApp } from "../lib/harness"
import { ANSWERS, PROVIDERS, clientOf, moved } from "../lib/providers"

const app = await startApp()
const errorOf = (answer: Pick<Answer, "status" | "headers">) => {
  expect(answer.status).toBe(302)
  const to = new URL(answer.headers.get("location")!, app.origin)
  expect(to.origin).toBe(app.origin)
  return to.searchParams.get("error")
}
const users = async (email: string) => (await app.db`SELECT id FROM auth_user WHERE email = ${email}`).length

// Each provider once: does the data fit the answers in its docs?
describe("every provider", () => {
  test.each(Object.keys(PROVIDERS))("%s", async (name) => {
    const provider = PROVIDERS[name]!
    const { expect: wanted, callback = {}, discovery } = ANSWERS[name]!
    const browser = app.browser()
    const start = await browser.post(`/auth/${name}/start`)
    expect([start.status, start.text.includes("secret")]).toEqual([200, false])
    const url = new URL(start.body.url)
    const q = Object.fromEntries(url.searchParams)
    expect(url.origin + url.pathname).toBe(app.providers.at((discovery?.authorization_endpoint ?? provider.authorize)).split("?")[0]!)
    expect(q).toMatchObject({
      response_type: "code", [provider.client_params?.[0] ?? "client_id"]: clientOf(name).id, redirect_uri: `${app.origin}/auth/${name}/callback`,
      ...(provider.scope && { scope: provider.scope }), ...(provider.pkce && { code_challenge_method: "S256" }), ...provider.params,
    })
    for (const key of ["state", ...(provider.pkce ? ["code_challenge"] : []), ...(provider.nonce ? ["nonce"] : [])]) expect(q[key]).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Object.keys(callback)).toEqual((provider.callback ?? []).filter((field) => field !== "state"))

    app.providers.refused = ""
    const back = await browser.visit(app.providers.approve(start.body.url))
    expect([errorOf(back), app.providers.refused]).toEqual([null, ""])
    const user = await browser.user()
    expect(user).toMatchObject({ email: wanted.email, email_confirmed: wanted.email !== null, name: wanted.name, picture: wanted.picture, has_password: false, providers: [name] })
    const [identity] = await app.db`SELECT provider_user_id FROM auth_identity WHERE provider = ${name}`
    expect(identity.provider_user_id).toBe(wanted.id)

    // Known by that id from now on, whatever the email is.
    const again = app.browser()
    await app.through(again, name, { email: newEmail("moved"), verified: false })
    expect(await again.user()).toEqual(user)
  })
})

// From here on, each attack once: the code is the same for all of them.
test("the browser that starts gets its own cookie, and nothing of it goes to the provider", async () => {
  const answer = await app.browser().post("/auth/google/start", { return_to: "/inbox" })
  const cookie = answer.cookies.find((c) => c.name === "auth_flow")!
  expect(cookie.attributes).toMatchObject({ path: "/", httponly: "", samesite: "Lax", "max-age": "600" })
  expect(answer.body.url).not.toContain(cookie.value)
})

test("a name is cleaned, and a picture is an https address or nothing", async () => {
  const browser = app.browser()
  const person = { id: newId(), email: newEmail(), name: "Ana\u0007 Cole" }
  const back = await app.through(browser, "google", { ...person, email: person.email.toUpperCase(), set: { "claims.picture": "javascript:alert(1)" } }, { return_to: "/inbox?tab=2" })
  expect(back.headers.get("location")).toMatch(/^(http:\/\/localhost:\d+)?\/inbox\?tab=2$/)
  expect(browser.jar.has("auth_flow")).toBe(false)
  expect(await browser.user()).toMatchObject({ email: person.email, name: "Ana Cole", picture: null })
})

test("a picture that needs a missing piece is no picture", async () => {
  const browser = app.browser()
  await app.through(browser, "discord", { id: "80351110224678913", email: newEmail(), set: { "user.avatar": null } })
  expect((await browser.user()).picture).toBeNull()
})

test("only the browser that started can finish, and only once", async () => {
  const mine = app.browser()
  const start = await mine.post("/auth/google/start")
  const callback = app.providers.approve(start.body.url, { id: newId(), email: newEmail() })
  // The attacker's own link, opened by a victim: with no cookie, and in the middle of a sign-in.
  const victim = app.browser()
  expect(errorOf(await victim.visit(callback))).toBe("sign_in_expired")
  await victim.post("/auth/google/start")
  expect(errorOf(await victim.visit(callback))).toBe("sign_in_expired")
  expect(await victim.user()).toBeNull()

  const flow = mine.jar.get("auth_flow")!
  const copies = Array.from({ length: 5 }, () => {
    const copy = app.browser()
    copy.jar.set("auth_flow", flow)
    return copy
  })
  const errors = (await Promise.all(copies.map((c) => c.visit(callback)))).map(errorOf)
  expect(errors.filter((e) => e === null)).toHaveLength(1)
  expect(errors.filter((e) => e === "sign_in_expired")).toHaveLength(4)
})

test("an old, invented or misplaced callback is refused", async () => {
  const browser = app.browser()
  const go = async (change: (url: URL) => void) => {
    const start = await browser.post("/auth/google/start")
    const url = new URL(app.providers.approve(start.body.url, { id: newId(), email: newEmail() }))
    change(url)
    return errorOf(await browser.visit(url.toString()))
  }
  expect(await go((u) => (u.pathname = "/auth/github/callback"))).toBe("sign_in_expired")
  expect(await go((u) => u.searchParams.set("state", "a".repeat(43)))).toBe("sign_in_expired")
  expect(await go((u) => u.searchParams.delete("state"))).toBe("sign_in_expired")
  expect(await go((u) => u.searchParams.delete("code"))).toBe("sign_in_failed")
  expect(await go((u) => u.searchParams.set("code", "invented"))).toBe("sign_in_failed")
  expect(await go((u) => u.searchParams.set("error", "access_denied"))).toBe("sign_in_cancelled")
  expect(await go((u) => u.searchParams.set("error", "<script>alert(1)</script>"))).toBe("sign_in_failed")
  const start = await browser.post("/auth/google/start")
  const late = app.providers.approve(start.body.url, { id: newId(), email: newEmail() })
  await app.db`UPDATE auth_flow SET expires_at = ${now() - 1}`
  expect(errorOf(await browser.visit(late))).toBe("sign_in_expired")
  expect(await browser.user()).toBeNull()
})

test("a code stolen from another visit is worth nothing here", async () => {
  const victim = await app.browser().post("/auth/google/start")
  const stolen = new URL(app.providers.approve(victim.body.url, { id: newId(), email: newEmail() })).searchParams.get("code")!
  const thief = app.browser()
  const start = await thief.post("/auth/google/start")
  const url = new URL(app.providers.approve(start.body.url, { id: newId(), email: newEmail() }))
  url.searchParams.set("code", stolen)
  expect(errorOf(await thief.visit(url.toString()))).toBe("sign_in_failed")
  expect(app.providers.refused).toContain("PKCE")
})

test.each(["google", "github"])("%s in trouble is a sign-in that failed, nothing worse", async (provider) => {
  for (const trouble of ["broken", "huge", "redirect", "bare"] as const) {
    const browser = app.browser()
    const start = await browser.post(`/auth/${provider}/start`)
    app.providers.trouble = trouble
    const answer = await browser.visit(app.providers.approve(start.body.url, { id: newId(), email: newEmail() }))
    app.providers.trouble = "none"
    expect([trouble, errorOf(answer)]).toEqual([trouble, "sign_in_failed"])
  }
  expect(app.providers.followed).toBe(false)
})

test("coming back never leaves the app", async () => {
  const browser = app.browser()
  for (const return_to of ["", "inbox", "https://evil.example", "//evil.example", "/\\evil.example", "\\/evil.example", "/\t/evil.example", " /inbox", "/a\r\nset-cookie: x=1", "javascript:alert(1)", "/é", "/a\\b", `/${"a".repeat(600)}`]) {
    const answer = await browser.post("/auth/google/start", { return_to })
    expect([return_to.slice(0, 30), answer.status, answer.body.error?.code]).toEqual([return_to.slice(0, 30), 400, "invalid_request"])
  }
})

test("an ID token is checked claim by claim", async () => {
  const wrong: [string, unknown][] = [
    ["iss", "https://evil.example"], ["iss", undefined], ["aud", "someone-else"], ["aud", ["google-client", "someone-else"]], ["aud", undefined],
    ["exp", now() - 120], ["exp", undefined], ["iat", now() + 3600], ["nonce", "a".repeat(43)], ["nonce", undefined], ["sub", ""], ["sub", undefined], ["sub", 7],
  ]
  for (const [claim, value] of wrong) {
    const email = newEmail()
    const answer = await app.through(app.browser(), "google", { id: newId(), email, set: { [`claims.${claim}`]: value } })
    expect([claim, value, errorOf(answer)]).toEqual([claim, value, "sign_in_failed"])
    expect(await users(email)).toBe(0)
  }
})

test("Microsoft's issuer has to be the tenant the token names", async () => {
  const id = newId()
  expect(errorOf(await app.through(app.browser(), "microsoft", { id, set: { "claims.tid": "99999999-2222-3333-4444-555555555555" } }))).toBe("sign_in_failed")
  expect(errorOf(await app.through(app.browser(), "microsoft", { id, set: { "claims.tid": undefined } }))).toBe("sign_in_failed")
})

test.skipIf(onlyRunning)("one Microsoft tenant is that one only", async () => {
  const tenant = "11111111-2222-3333-4444-555555555555"
  const own = await startApp({ MICROSOFT_TENANT: tenant })
  await moved("microsoft", "/common/", `/${tenant}/`, async () => {
    const other = "99999999-2222-3333-4444-555555555555"
    const errorOf = (answer: Answer) => new URL(answer.headers.get("location")!, own.origin).searchParams.get("error")
    const set = { "claims.tid": other, "claims.iss": `https://login.microsoftonline.com/${other}/v2.0` }
    expect(errorOf(await own.through(own.browser(), "microsoft", { id: newId(), email: newEmail(), set }))).toBe("sign_in_failed")
    expect(errorOf(await own.through(own.browser(), "microsoft", { id: newId(), email: newEmail() }))).toBeNull()
  })
})

test("an answer without a permanent id signs nobody in", async () => {
  for (const id of [undefined, null, "", { a: 1 }, true, 1.5])
    expect([id, errorOf(await app.through(app.browser(), "github", { email: newEmail(), set: { "user.id": id } }))]).toEqual([id, "sign_in_failed"])
})

test("an id made of two parts can't be split another way", async () => {
  const set = { "user.https://slack.com/team_id": "T1:U1", "user.https://slack.com/user_id": "U2" }
  expect(errorOf(await app.through(app.browser(), "slack", { set }))).toBe("sign_in_failed")
})

test("Apple's form brings no cookies, and only leads to the usual visit", async () => {
  const browser = app.browser()
  const start = await browser.post("/auth/apple/start")
  const q = new URL(app.providers.approve(start.body.url, { id: newId(), email: newEmail() })).searchParams
  const send = (path: string, fields: Record<string, string>) =>
    app.browser().send("POST", path, { body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://appleid.apple.com", "sec-fetch-site": "cross-site" } })
  const user = JSON.stringify({ name: { firstName: "Ana", lastName: "Cole" }, email: "someone-else@example.com" })
  const posted = await send("/auth/apple/callback", { code: q.get("code")!, state: q.get("state")!, user })
  expect([posted.status, posted.cookies]).toEqual([303, []])
  const next = posted.headers.get("location")!
  expect(next).toStartWith(`${app.origin}/auth/apple/callback?`)
  expect(next).not.toContain("someone-else")
  expect(errorOf(await app.browser().visit(next))).toBe("sign_in_expired")
  expect(errorOf(await browser.visit(next))).toBeNull()
  expect((await browser.user()).name).toBe("Ana Cole")
  // Nobody else may post there.
  expect((await send("/auth/google/callback", { code: "x", state: "y" })).status).toBe(403)
})

test("an OpenID provider's discovery document has to be its own", async () => {
  const discovery = ANSWERS.oidc!.discovery
  const start = async (changes: object) => {
    const fresh = await startApp()
    ANSWERS.oidc!.discovery = { ...discovery, ...changes }
    const answer = await fresh.browser().post("/auth/oidc/start").catch((error) => error)
    ANSWERS.oidc!.discovery = discovery
    return answer
  }
  for (const changes of [{ issuer: "https://evil.example" }, { token_endpoint: "http://evil.example/token" }, { authorization_endpoint: "javascript:alert(1)" }])
    expect(String(await start(changes))).toContain("answered 500")
})

test("two answers about two people sign nobody in", async () => {
  expect(errorOf(await app.through(app.browser(), "oidc", { set: { "user.sub": "someone-else" } }))).toBe("sign_in_failed")
})

test("the same id at two providers is two people", async () => {
  const id = newId()
  const one = app.browser()
  const two = app.browser()
  await app.through(one, "google", { id, email: newEmail() })
  await app.through(two, "github", { id, email: newEmail() })
  expect((await one.user()).id).not.toBe((await two.user()).id)
})

test("the last way in stays, even when both are removed at once", async () => {
  const { browser, id } = await app.member()
  await app.db`UPDATE auth_user SET password_hash = NULL WHERE id = ${id}`
  for (let round = 0; round < 10; round++) {
    await app.db`DELETE FROM auth_identity WHERE user_id = ${id}`
    for (const provider of ["google", "github"])
      await app.db`INSERT INTO auth_identity (provider, provider_user_id, user_id, created_at) VALUES (${provider}, ${newId()}, ${id}, ${now()})`
    const answers = await Promise.all(["google", "github"].map((p) => browser.delete(`/auth/identities/${p}`)))
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect(answers.find((a) => a.status === 409)!.body.error.code).toBe("last_way_in")
  }
})

test("coming in with Google replaces the session that was there", async () => {
  const { browser, id } = await app.member()
  const before = browser.token
  await app.through(browser, "google", { id: newId(), email: newEmail() })
  expect(browser.token).not.toBe(before!)
  expect((await browser.user()).id).not.toBe(id)
  expect(await app.sessions(id)).toHaveLength(0)
})

test("null in a field that may be left out is as good as leaving it out", async () => {
  expect((await app.browser().post("/auth/google/start", { return_to: null, link: null })).status).toBe(200)
})
