import { describe, expect, test } from "../lib/check"
import { type Answer, PASSWORD, at, newEmail, newId, now, onlyRunning, startApp } from "../lib/harness"
import { ANSWERS, ANY, ONE, PROVIDERS, TWO, clientOf, moved, need } from "../lib/providers"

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
    const start = await browser.leave(name)
    expect([start.status, start.url.includes("secret")]).toEqual([302, false])
    const url = new URL(start.url)
    const q = Object.fromEntries(url.searchParams)
    expect(url.origin + url.pathname).toBe(app.providers.at((discovery?.authorization_endpoint ?? provider.authorize)).split("?")[0]!)
    expect(q).toMatchObject({
      response_type: "code", [provider.client_params?.[0] ?? "client_id"]: clientOf(name).id, redirect_uri: app.origin + at(`/auth/sign-in/${name}/callback`),
      ...(provider.scope && { scope: provider.scope }), ...(provider.pkce && { code_challenge_method: "S256" }), ...provider.params,
    })
    for (const key of ["state", ...(provider.pkce ? ["code_challenge"] : []), ...(provider.nonce ? ["nonce"] : [])]) expect(q[key]).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Object.keys(callback)).toEqual((provider.callback ?? []).filter((field) => field !== "state"))

    app.providers.refused = ""
    const back = await browser.visit(app.providers.approve(start.url))
    expect([errorOf(back), app.providers.refused]).toEqual([null, ""])
    const user = await browser.user()
    expect(user).toMatchObject({ email: wanted.email, email_confirmed: wanted.email !== null, name: wanted.name, picture: wanted.picture, has_password: false, providers: [name] })
    const [identity] = await app.db`SELECT provider_user_id FROM auth_account WHERE provider = ${name} AND user_id = ${user.id}`
    expect(identity.provider_user_id).toBe(wanted.id)

    // Known by that id from now on, whatever the email is.
    const again = app.browser()
    await app.through(again, name, { email: newEmail("moved"), verified: false })
    expect(await again.user()).toEqual(user)
  })
})

// From here on, each attack once: the code is the same for all of them.
test("the browser that starts gets its own cookie, and nothing of it goes to the provider", async () => {
  const answer = await app.browser().leave(ANY, { redirect_url: "/inbox" })
  const cookie = answer.cookies.find((c) => c.name === "auth_flow")!
  expect(cookie.attributes).toMatchObject({ path: "/", httponly: "", samesite: "Lax", "max-age": "600" })
  expect(answer.url).not.toContain(cookie.value)
})

test("only a click in this app sets off: nothing else is counted, or disturbs who is on their way", async () => {
  const browser = app.browser()
  const { url } = await browser.leave(TWO)
  const flow = browser.jar.get("auth_flow")
  const rows = async () => JSON.stringify([await app.db`SELECT count(*) AS n FROM auth_flow`, await app.db`SELECT key, count FROM auth_limit WHERE key LIKE ${`%${browser.address}`}`])
  const before = await rows()
  const click = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }
  // Read ahead by the browser, by a framework's own fetch, as a picture, and by whoever only looks.
  for (const [method, headers] of [
    ["GET", { ...click, "sec-purpose": "prefetch" }], ["GET", { ...click, "sec-purpose": "prefetch;prerender" }],
    ["GET", { ...click, "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }], ["GET", { ...click, "sec-fetch-dest": "image" }],
    ["GET", { ...click, "sec-fetch-dest": "iframe" }], ["HEAD", click], ["POST", {}],
  ] as const) {
    const answer = await browser.send(method, `/auth/sign-in/${ONE}`, { headers })
    expect([headers, answer.status, answer.cookies]).toEqual([headers, 404, []])
  }
  // A link on another site leads to our page, where the person chooses.
  for (const site of ["cross-site", "same-site"]) {
    const answer = await browser.send("GET", `/auth/sign-in/${ONE}?redirect_url=/x`, { headers: { ...click, "sec-fetch-site": site } })
    expect([errorOf(answer), new URL(answer.headers.get("location")!, app.origin).pathname, answer.cookies]).toEqual([null, "/sign-in", []])
  }
  expect([browser.jar.get("auth_flow"), await rows()]).toEqual([flow, before])
  expect(errorOf(await browser.visit(app.providers.approve(url, { id: newId(), email: newEmail() })))).toBeNull()
  // Typed or bookmarked, and browsers that say nothing.
  for (const headers of [{ ...click, "sec-fetch-site": "none" }, {}])
    expect((await app.browser().send("GET", `/auth/sign-in/${ONE}`, { headers })).headers.get("location")).toStartWith(app.providers.url)
})

test("a name is cleaned, and a picture is an https address or nothing", async () => {
  const browser = app.browser()
  const person = { id: newId(), email: newEmail(), name: "Ana\u0007 Cole" }
  const back = await app.through(browser, "google", { ...person, email: person.email.toUpperCase(), set: { "claims.picture": "javascript:alert(1)" } }, { redirect_url: "/inbox?tab=2" })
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
  const start = await mine.leave(ANY)
  const callback = app.providers.approve(start.url, { id: newId(), email: newEmail() })
  // The attacker's own link, opened by a victim: with no cookie, and in the middle of a sign-in.
  const victim = app.browser()
  expect(errorOf(await victim.visit(callback))).toBe("sign_in_expired")
  const own = await victim.leave(ANY)
  expect(errorOf(await victim.visit(callback))).toBe("sign_in_expired")
  expect(await victim.user()).toBeNull()
  // Their own visit goes on.
  expect(errorOf(await victim.visit(app.providers.approve(own.url, { id: newId(), email: newEmail() })))).toBeNull()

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

test("saying no is a cancel, also in the provider's own words", async () => {
  const words = Object.entries(PROVIDERS).flatMap(([name, { cancelled = [] }]) => cancelled.map((word) => [name, word] as const))
  need(ANY)
  if ("apple" in PROVIDERS) expect(words).toContainEqual(["apple", "user_cancelled_authorize"])
  if ("linkedin" in PROVIDERS) expect(words).toContainEqual(["linkedin", "user_cancelled_login"])
  for (const [name, word] of words) {
    const browser = app.browser()
    const { state } = Object.fromEntries(new URL((await browser.leave(name)).url).searchParams)
    expect([name, word, errorOf(await browser.visit(`/auth/sign-in/${name}/callback?error=${word}&state=${state}`))]).toEqual([name, word, "sign_in_cancelled"])
  }
})

test("an error takes the place of the one in redirect_url, and leaves the rest alone", async () => {
  const { browser } = await app.member()
  const start = await browser.leave(ANY, { link: true, redirect_url: "/a%20b?q=x%20y&error=old&%65rror=older&z=1+2#here" })
  const url = new URL(app.providers.approve(start.url))
  url.searchParams.set("error", "access_denied")
  const to = (await browser.visit(url.toString())).headers.get("location")!
  expect(to.replace(app.origin, "")).toBe("/a%20b?q=x%20y&z=1+2&error=sign_in_cancelled#here")
})

test("a provider that is off has no callback, and only a real visit uses one up", async () => {
  const browser = app.browser()
  expect((await browser.visit("/auth/sign-in/myspace/callback?code=x&state=y")).body.error.code).toBe("not_found")
  const start = await browser.leave(ANY)
  const url = app.providers.approve(start.url, { email: newEmail() })
  expect((await browser.send("HEAD", url)).status).toBe(404)
  expect(errorOf(await browser.visit(url))).toBeNull()
})

test("trouble of our own while someone comes back still ends on a page", async () => {
  await app.failing("INSERT", "auth_account", async () => {
    expect(errorOf(await app.through(app.browser(), ONE, { id: newId(), email: newEmail() }))).toBe("sign_in_failed")
  })
})

test("an old, invented or misplaced callback is refused", async () => {
  const browser = app.browser()
  const go = async (change: (url: URL) => void) => {
    const start = await browser.leave(TWO)
    const url = new URL(app.providers.approve(start.url, { id: newId(), email: newEmail() }))
    change(url)
    return errorOf(await browser.visit(url.toString()))
  }
  expect(await go((u) => (u.pathname = at(`/auth/sign-in/${ONE}/callback`)))).toBe("sign_in_expired")
  expect(await go((u) => u.searchParams.set("state", "a".repeat(43)))).toBe("sign_in_expired")
  expect(await go((u) => u.searchParams.delete("state"))).toBe("sign_in_expired")
  expect(await go((u) => u.searchParams.delete("code"))).toBe("sign_in_failed")
  expect(await go((u) => u.searchParams.set("code", "invented"))).toBe("sign_in_failed")
  expect(await go((u) => u.searchParams.set("error", "access_denied"))).toBe("sign_in_cancelled")
  expect(await go((u) => u.searchParams.set("error", "user_cancelled_login"))).toBe("sign_in_failed")
  expect(await go((u) => u.searchParams.set("error", "<script>alert(1)</script>"))).toBe("sign_in_failed")
  const start = await browser.leave(TWO)
  const late = app.providers.approve(start.url, { id: newId(), email: newEmail() })
  await app.db`UPDATE auth_flow SET expires_at = ${now() - 1}`
  expect(errorOf(await browser.visit(late))).toBe("sign_in_expired")
  expect(await browser.user()).toBeNull()
})

test("a code stolen from another visit is worth nothing here", async () => {
  const name = Object.keys(PROVIDERS).find((one) => PROVIDERS[one]!.pkce) ?? "a provider with PKCE"
  const victim = await app.browser().leave(name)
  const stolen = new URL(app.providers.approve(victim.url, { id: newId(), email: newEmail() })).searchParams.get("code")!
  const thief = app.browser()
  const start = await thief.leave(name)
  const url = new URL(app.providers.approve(start.url, { id: newId(), email: newEmail() }))
  url.searchParams.set("code", stolen)
  expect(errorOf(await thief.visit(url.toString()))).toBe("sign_in_failed")
  expect(app.providers.refused).toContain("PKCE")
})

test.each(["google", "github"])("%s in trouble is a sign-in that failed, nothing worse", async (provider) => {
  for (const trouble of ["broken", "huge", "redirect", "bare"] as const) {
    const browser = app.browser()
    const start = await browser.leave(provider)
    app.providers.trouble = trouble
    const answer = await browser.visit(app.providers.approve(start.url, { id: newId(), email: newEmail() }))
    app.providers.trouble = "none"
    expect([trouble, errorOf(answer)]).toEqual([trouble, "sign_in_failed"])
  }
  expect(app.providers.followed).toBe(false)
})

test("a list that is no list is trouble, not an account without an email", async () => {
  const email = newEmail()
  const browser = app.browser()
  const start = await browser.leave("github")
  app.providers.trouble = "shapeless"
  const answer = await browser.visit(app.providers.approve(start.url, { id: newId(), email }))
  app.providers.trouble = "none"
  expect(errorOf(answer)).toBe("sign_in_failed")
})

test("an answer without an access token is trouble, also where only the ID token is read", async () => {
  for (const token of [undefined, "", 7]) {
    app.providers.access = () => token
    const answer = await app.through(app.browser(), ANY, { id: newId(), email: newEmail() })
    app.providers.access = (one) => one
    expect([token, errorOf(answer)]).toEqual([token, "sign_in_failed"])
  }
})

test("the times in an ID token may have a fraction", async () => {
  const set = { "claims.exp": now() + 3600.5, "claims.iat": now() - 0.25 }
  expect(errorOf(await app.through(app.browser(), "google", { id: newId(), email: newEmail(), set }))).toBeNull()
})

test("coming back never leaves the app", async () => {
  const browser = app.browser()
  for (const redirect_url of ["", "inbox", "https://evil.example", "//evil.example", "/\\evil.example", "\\/evil.example", "/\t/evil.example", " /inbox", "/a\r\nset-cookie: x=1", "javascript:alert(1)", "/é", "/a\\b", "/a b", `/${"a".repeat(600)}`]) {
    for (const link of [false, true]) {
      const answer = await browser.leave(ANY, { redirect_url, link })
      expect([redirect_url.slice(0, 30), link, answer.status, answer.body?.error.code]).toEqual([redirect_url.slice(0, 30), link, 400, "invalid_request"])
    }
  }
})

test("an ID token is checked claim by claim", async () => {
  const wrong: [string, unknown][] = [
    ["iss", "https://evil.example"], ["iss", undefined], ["aud", "someone-else"], ["aud", ["google-client", "someone-else"]], ["aud", undefined],
    ["exp", now() - 120], ["exp", undefined], ["iat", now() + 3600], ["iat", undefined], ["nonce", "a".repeat(43)], ["nonce", undefined], ["sub", ""], ["sub", undefined], ["sub", 7],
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
  need("microsoft")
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
  const seen = new Set<string>()
  for (const [team, user] of [["T1:U1", "U2"], ["T1", "U1:U2"], ["T1%3AU1", "U2"]]) {
    const browser = app.browser()
    expect(errorOf(await app.through(browser, "slack", { set: { "user.https://slack.com/team_id": team, "user.https://slack.com/user_id": user } }))).toBeNull()
    seen.add((await browser.user()).id)
  }
  expect(seen.size).toBe(3)
})

test("ids that only a rounded number would mix up stay apart", async () => {
  const pairs = [["9007199254740992", "9007199254740993"].map((id) => (JSON as any).rawJSON(id)), ["9007199254740992", "9007199254740993"], ["\ud83d", "\ud83e"], ["a\ufffd", "a\ufffd"]]
  for (const ids of pairs) {
    const who = []
    for (const id of ids) {
      const browser = app.browser()
      // Refusing such a number is fine too. Taking one for the other is not.
      const error = errorOf(await app.through(browser, "github", { email: null, set: { "user.id": id } }))
      expect([null, "sign_in_failed"]).toContain(error)
      if (!error) who.push((await browser.user()).id)
    }
    // What was replaced already can't be told apart any more.
    if (ids[0] === ids[1]) expect(who).toEqual([])
    expect(new Set(who).size).toBe(who.length)
  }
})

test("a long name is cut between characters, and half of one locks nobody out", async () => {
  for (const [name, wanted] of [["👩".repeat(150), "👩".repeat(100)], ["Ana \ud83d", "Ana \ufffd"]] as const) {
    const [browser, person] = [app.browser(), { id: newId(), email: newEmail(), name }]
    for (let visit = 0; visit < 2; visit++) expect(errorOf(await app.through(browser, ANY, person))).toBeNull()
    expect((await browser.user()).name).toBe(wanted)
  }
})

test("a provider nobody can reach is a failed sign-in, and the log keeps quiet about secrets", async () => {
  need(ANY)
  const waiting = await Promise.all(["wechat", "tiktok", "github", "slack", ANY].filter((name) => name in PROVIDERS).map(async (name) => {
    const browser = app.browser()
    const start = await browser.leave(name)
    return { browser, url: app.providers.approve(start.url) }
  }))
  await app.providers.gone(async () => {
    for (const { browser, url } of waiting) expect(errorOf(await browser.visit(url))).toBe("sign_in_failed")
  })
  expect(app.leaked()).toEqual([])
})

test("Apple's form brings no cookies, and only leads to the usual visit", async () => {
  const browser = app.browser()
  const start = await browser.leave("apple")
  const q = new URL(app.providers.approve(start.url, { id: newId(), email: newEmail() })).searchParams
  const send = (path: string, fields: Record<string, string>) =>
    app.browser().send("POST", path, { body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://appleid.apple.com", "sec-fetch-site": "cross-site" } })
  const user = JSON.stringify({ name: { firstName: "Ana", lastName: "Cole" }, email: "someone-else@example.com" })
  const posted = await send("/auth/sign-in/apple/callback", { code: q.get("code")!, state: q.get("state")!, user })
  expect([posted.status, posted.cookies]).toEqual([303, []])
  const next = posted.headers.get("location")!
  expect(next).toStartWith(`${app.origin}${at("/auth/sign-in/apple/callback")}?`)
  expect(next).not.toContain("someone-else")
  expect(errorOf(await app.browser().visit(next))).toBe("sign_in_expired")
  expect(errorOf(await browser.visit(next))).toBeNull()
  expect((await browser.user()).name).toBe("Ana Cole")
  const huge = await send("/auth/sign-in/apple/callback", { code: "x".repeat(20_000), state: "y" })
  expect([huge.status, huge.body.error.code]).toEqual([413, "too_large"])
  const app_s = await app.phone().post("/auth/sign-in/apple/callback", { code: "x", state: "y" })
  expect([app_s.status, app_s.body.error.code]).toEqual([400, "invalid_request"])
  // Nobody else may post there.
  expect((await send("/auth/sign-in/google/callback", { code: "x", state: "y" })).status).toBe(403)
})

test("an OpenID provider's discovery document has to be its own", async () => {
  const discovery = ANSWERS.oidc!.discovery
  const start = async (changes: object) => {
    const fresh = await startApp()
    ANSWERS.oidc!.discovery = { ...discovery, ...changes }
    const answer = await fresh.browser().leave("oidc")
    ANSWERS.oidc!.discovery = discovery
    // It is asked again next time, so that trouble there is not for good.
    expect((await fresh.browser().leave("oidc")).url).toContain("/authorize")
    return answer
  }
  for (const changes of [{ issuer: "https://evil.example" }, { token_endpoint: "http://evil.example/token" }, { authorization_endpoint: "javascript:alert(1)" }])
    expect((await start(changes)).url).toEndWith("/sign-in?error=sign_in_failed")
})

test.skipIf(onlyRunning)("a discovery document without a user address, or with questions in it, works", async () => {
  const discovery = ANSWERS.oidc!.discovery
  const fresh = await startApp()
  ANSWERS.oidc!.discovery = { ...discovery, userinfo_endpoint: undefined, authorization_endpoint: `${discovery.authorization_endpoint}?team=a%20b`, token_endpoint: `${discovery.token_endpoint}?team=1` }
  const browser = fresh.browser()
  const start = await browser.leave("oidc")
  ANSWERS.oidc!.discovery = discovery
  expect(new URL(start.url).searchParams.get("team")).toBe("a b")
  await browser.visit(fresh.providers.approve(start.url, { set: { "claims.name": "Ana Cole" } }))
  expect((await browser.user()).name).toBe("Ana Cole")
})

test("two answers about two people sign nobody in", async () => {
  expect(errorOf(await app.through(app.browser(), "oidc", { set: { "user.sub": "someone-else" } }))).toBe("sign_in_failed")
})

test("the same id at two providers is two people", async () => {
  const id = newId()
  const one = app.browser()
  const two = app.browser()
  await app.through(one, TWO, { id, email: newEmail() })
  await app.through(two, ONE, { id, email: newEmail() })
  expect((await one.user()).id).not.toBe((await two.user()).id)
})

test("the last way in stays, even when both are removed at once", async () => {
  need(TWO)
  const { browser, id } = await app.member()
  // As if a provider had made it: with an inbox of their own, a code would be a way in too.
  await app.db`UPDATE auth_user SET from_mail = 0 WHERE id = ${id}`
  for (let round = 0; round < 10; round++) {
    await app.db`DELETE FROM auth_account WHERE user_id = ${id}`
    for (const provider of [TWO, ONE])
      await app.db`INSERT INTO auth_account (provider, provider_user_id, user_id, created_at) VALUES (${provider}, ${newId()}, ${id}, ${now()})`
    const answers = await Promise.all([TWO, ONE].map((p) => browser.delete(`/auth/providers/${p}`)))
    // The second may also find that its cookie was replaced by the first.
    const refused = answers.filter((a) => a.status !== 200).map((a) => a.body.error.code)
    expect(refused).toEqual([expect.stringMatching(/^(last_way_in|signed_out)$/)])
    const left = await app.db`SELECT provider FROM auth_account WHERE user_id = ${id}`
    expect(left).toHaveLength(1)
    expect((await browser.delete(`/auth/providers/${left[0].provider}`)).body.error.code).toBe("last_way_in")
  }
})

test("coming in with a provider replaces the session that was there", async () => {
  const { browser, id } = await app.member()
  const before = browser.token
  await app.through(browser, ANY, { id: newId(), email: newEmail() })
  expect(browser.token).not.toBe(before!)
  expect((await browser.user()).id).not.toBe(id)
  expect(await app.sessions(id)).toHaveLength(0)
})

test("null in a field that may be left out is as good as leaving it out", async () => {
  need(ANY)
  const { browser } = await app.member()
  expect((await browser.post(`/auth/providers/${ANY}`, { redirect_url: null })).status).toBe(200)
})
