import { describe, expect, test } from "bun:test"
import { PASSWORD, newEmail, newId, now, startApp } from "../lib/harness"

const app = await startApp()
const errorOf = (answer: { status: number; headers: Headers }) => {
  expect(answer.status).toBe(302)
  const to = new URL(answer.headers.get("location")!, app.origin)
  expect(to.origin).toBe(app.origin)
  return to.searchParams.get("error")
}
const users = async (email: string) => (await app.db`SELECT id FROM auth_user WHERE email = ${email}`).length

describe.each(["google", "github"] as const)("%s", (provider) => {
  test("sends the browser off with everything the provider needs to protect it", async () => {
    const browser = app.browser()
    const answer = await browser.post(`/auth/${provider}/start`, { return_to: "/inbox" })
    const url = new URL(answer.body.url)
    const q = Object.fromEntries(url.searchParams)
    expect(url.origin + url.pathname).toBe(app.providers.url + (provider === "google" ? "/authorize" : "/login/oauth/authorize"))
    expect(q).toMatchObject({
      response_type: "code", client_id: `${provider}-client`, redirect_uri: `${app.origin}/auth/${provider}/callback`,
      code_challenge_method: "S256", scope: provider === "google" ? "openid email profile" : "user:email",
    })
    for (const key of ["state", "code_challenge", ...(provider === "google" ? ["nonce"] : [])]) expect(q[key]).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(answer.body.url).not.toContain("secret")
    const cookie = answer.cookies.find((c) => c.name === "auth_flow")!
    expect(cookie.attributes).toMatchObject({ path: "/", httponly: "", samesite: "Lax", "max-age": "600" })
    expect(answer.body.url).not.toContain(cookie.value)
    expect(Object.values(q)).not.toContain(cookie.value)
  })

  test("makes an account the first time, and knows the person by id after that", async () => {
    const id = newId()
    const email = newEmail()
    const first = app.browser()
    const back = await app.through(first, provider, { id, email: email.toUpperCase(), name: "Ana\u0007 Reyes" }, { return_to: "/inbox?tab=2" })
    expect(back.headers.get("location")).toMatch(/^(http:\/\/localhost:\d+)?\/inbox\?tab=2$/)
    expect(first.jar.has("auth_flow")).toBe(false)
    const user = await first.user()
    expect(user).toMatchObject({ email, email_confirmed: true, name: "Ana Reyes", has_password: false, providers: [provider] })

    const second = app.browser()
    await app.through(second, provider, { id, email: newEmail("moved"), verified: false })
    expect(await second.user()).toEqual(user)
  })

  test("only the browser that started can finish, and only once", async () => {
    const mine = app.browser()
    const start = await mine.post(`/auth/${provider}/start`)
    const callback = app.providers.approve(start.body.url, { id: newId(), email: newEmail() })
    // The attacker's own link, opened by a victim: with no cookie, and in the middle of a sign-in.
    const victim = app.browser()
    expect(errorOf(await victim.visit(callback))).toBe("sign_in_expired")
    await victim.post(`/auth/${provider}/start`)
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
      const start = await browser.post(`/auth/${provider}/start`)
      const url = new URL(app.providers.approve(start.body.url, { id: newId(), email: newEmail() }))
      change(url)
      return errorOf(await browser.visit(url.toString()))
    }
    const other = provider === "google" ? "github" : "google"
    expect(await go((u) => (u.pathname = `/auth/${other}/callback`))).toBe("sign_in_expired")
    expect(await go((u) => u.searchParams.set("state", "a".repeat(43)))).toBe("sign_in_expired")
    expect(await go((u) => u.searchParams.delete("state"))).toBe("sign_in_expired")
    expect(await go((u) => u.searchParams.delete("code"))).toBe("sign_in_failed")
    expect(await go((u) => u.searchParams.set("code", "invented"))).toBe("sign_in_failed")
    expect(await go((u) => u.searchParams.set("error", "access_denied"))).toBe("sign_in_cancelled")
    expect(await go((u) => u.searchParams.set("error", "<script>alert(1)</script>"))).toBe("sign_in_failed")
    const start = await browser.post(`/auth/${provider}/start`)
    const late = app.providers.approve(start.body.url, { id: newId(), email: newEmail() })
    await app.db`UPDATE auth_flow SET expires_at = ${now() - 1}`
    expect(errorOf(await browser.visit(late))).toBe("sign_in_expired")
    expect(await browser.user()).toBeNull()
  })

  test("a provider in trouble is a sign-in that failed, nothing worse", async () => {
    for (const trouble of ["broken", "huge", "redirect"] as const) {
      const browser = app.browser()
      const start = await browser.post(`/auth/${provider}/start`)
      app.providers.trouble = trouble
      const answer = await browser.visit(app.providers.approve(start.body.url, { id: newId(), email: newEmail() }))
      app.providers.trouble = "none"
      expect([trouble, errorOf(answer)]).toEqual([trouble, "sign_in_failed"])
    }
    expect(app.providers.followed).toBe(false)
  })

  test("a matching email never lets anyone into an existing account", async () => {
    const { email, id } = await app.member()
    const browser = app.browser()
    expect(errorOf(await app.through(browser, provider, { id: newId(), email }))).toBe("account_exists")
    expect(await browser.user()).toBeNull()
    expect(await app.db`SELECT * FROM auth_identity WHERE user_id = ${id}`).toHaveLength(0)
    expect((await app.browser().signIn(email)).status).toBe(200)
  })

  test("an address nobody verified makes no account", async () => {
    const email = newEmail()
    for (const person of [{ verified: false }, { email: undefined }, { email: "not an address" }]) {
      const browser = app.browser()
      expect(errorOf(await app.through(browser, provider, { id: newId(), email, ...person }))).toBe("email_not_verified")
      expect(await browser.user()).toBeNull()
    }
    expect(await users(email)).toBe(0)
  })

  test("linking, signing in with it, and unlinking", async () => {
    const { browser, email, id } = await app.member()
    const person = { id: newId(), email: newEmail("work") }
    const token = browser.token
    const since = app.mail.mails.length
    const back = await app.through(browser, provider, person, { link: true, return_to: "/settings" })
    expect(errorOf(back)).toBeNull()
    expect(browser.token).toBe(token!)
    await app.mail.wait(email, since)
    const again = app.browser()
    await app.through(again, provider, person)
    expect(await again.user()).toMatchObject({ id, email, providers: [provider] })

    // Not twice, and not somebody else's.
    expect(errorOf(await app.through(browser, provider, person, { link: true }))).toBeNull()
    expect(errorOf(await app.through(browser, provider, { id: newId(), email }, { link: true, return_to: "/settings?a=1" }))).toBe("already_linked")
    const stranger = (await app.member()).browser
    const theirs = await app.through(stranger, provider, person, { link: true, return_to: "/settings?a=1" })
    expect(theirs.headers.get("location")).toMatch(/\/settings\?a=1&error=already_linked$/)

    // Unlinking puts out whoever came in with it.
    expect((await browser.delete(`/auth/identities/${provider}`)).status).toBe(200)
    expect(await again.user()).toBeNull()
    expect((await browser.user()).providers).toEqual([])
    expect((await browser.delete(`/auth/identities/${provider}`)).status).toBe(404)
  })

  test("a link started by one account cannot end in another", async () => {
    const first = await app.member()
    const second = await app.member()
    const start = await first.browser.post(`/auth/${provider}/start`, { link: true })
    const callback = app.providers.approve(start.body.url, { id: newId(), email: first.email })
    await first.browser.signIn(second.email)
    expect(errorOf(await first.browser.visit(callback))).toBe("sign_in_expired")
    expect((await first.browser.user()).providers).toEqual([])
  })
})

test("coming back never leaves the app", async () => {
  const browser = app.browser()
  for (const return_to of ["", "inbox", "https://evil.example", "//evil.example", "/\\evil.example", "\\/evil.example", "/\t/evil.example", " /inbox", "/a\r\nset-cookie: x=1", "javascript:alert(1)", "/é", "/a\\b", `/${"a".repeat(600)}`]) {
    const answer = await browser.post("/auth/google/start", { return_to })
    expect([return_to.slice(0, 30), answer.status, answer.body.error?.code]).toEqual([return_to.slice(0, 30), 400, "invalid_request"])
  }
})

test("Google's word is checked claim by claim", async () => {
  const other = newId()
  const wrong: Record<string, unknown>[] = [
    { iss: "https://evil.example" }, { iss: undefined }, { aud: "someone-else" }, { aud: ["google-client", "someone-else"] }, { aud: undefined },
    { exp: now() - 120 }, { exp: undefined }, { iat: now() + 3600 }, { nonce: "a".repeat(43) }, { nonce: undefined },
    { sub: "" }, { sub: undefined }, { sub: 7 },
  ]
  for (const claims of wrong) {
    const email = newEmail()
    const browser = app.browser()
    expect([claims, errorOf(await app.through(browser, "google", { id: other, email, claims }))]).toEqual([claims, "sign_in_failed"])
    expect(await users(email)).toBe(0)
  }
  for (const email_verified of [undefined, "false", 0, null]) {
    const answer = await app.through(app.browser(), "google", { id: newId(), email: newEmail(), claims: { email_verified } })
    expect(errorOf(answer)).toBe("email_not_verified")
  }
})

test("GitHub's address counts only when it is primary and verified", async () => {
  const victim = newEmail("victim")
  for (const emails of [
    [{ email: victim, primary: true, verified: false }],
    [{ email: victim, primary: false, verified: true }, { email: newEmail(), primary: true, verified: false }],
    [],
  ])
    expect(errorOf(await app.through(app.browser(), "github", { id: newId(), publicEmail: victim, emails }))).toBe("email_not_verified")
  expect(await users(victim)).toBe(0)
})

test("the same number at Google and at GitHub is two people", async () => {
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

test("two first visits at once make one account", async () => {
  const person = { id: newId(), email: newEmail() }
  const answers = await Promise.all(Array.from({ length: 4 }, () => app.through(app.browser(), "google", person)))
  expect(await users(person.email)).toBe(1)
  for (const error of answers.map(errorOf)) expect([null, "account_exists"]).toContain(error)
})

test("coming in with Google replaces the session that was there", async () => {
  const { browser, id } = await app.member()
  const before = browser.token
  await app.through(browser, "google", { id: newId(), email: newEmail() })
  expect(browser.token).not.toBe(before!)
  expect((await browser.user()).id).not.toBe(id)
  expect(await app.sessions(id)).toHaveLength(0)
})

// SQLite writes one at a time, so nothing can come in between there.
test.skipIf(app.db.options.adapter === "sqlite")("a link removed while its Google is coming back opens nothing", async () => {
  const person = { id: newId(), email: newEmail() }
  const { browser, id } = await app.member()
  await app.through(browser, "google", person, { link: true })
  const other = app.browser()
  const start = await other.post("/auth/google/start", {})
  const url = app.providers.approve(start.body.url, person)
  let coming!: ReturnType<typeof other.visit>
  await app.db.begin(async (tx) => {
    await tx`UPDATE auth_user SET updated_at = updated_at WHERE id = ${id}`
    coming = other.visit(url)
    for (let i = 0; ; i++) {
      const [{ n }] = await app.db`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
      if (Number(n) > 0) break
      if (i === 300) throw new Error("The callback does not update the user's row first")
      await Bun.sleep(10)
    }
    await tx`DELETE FROM auth_identity WHERE user_id = ${id}`
  })
  expect(new URL((await coming).headers.get("location")!).searchParams.get("error")).toBe("sign_in_failed")
  expect(await other.user()).toBeNull()
})

test("null in a field that may be left out is as good as leaving it out", async () => {
  expect((await app.browser().post("/auth/google/start", { return_to: null, link: null })).status).toBe(200)
})
