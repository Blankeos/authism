import { describe, expect, test } from "../lib/check"
import { type Answer, OTHER_PASSWORD, PASSWORD, newEmail, linkIn, newId, onlyRunning, startApp, onSqlite, until } from "../lib/harness"
import { ANY, ONE, PROVIDERS, SURE, called, moved, need } from "../lib/providers"

const app = await startApp()
const errorOf = (answer: Pick<Answer, "headers">) => new URL(answer.headers.get("location")!, app.origin).searchParams.get("error")
const identities = (id: string) => app.db`SELECT provider FROM auth_account WHERE provider <> 'password' AND user_id = ${id}`

/** Whose word for an email is enough. Adding one here needs a source in the data file. */

describe("an email that has an account already", () => {
  test("opens it only for the providers whose word is enough", async () => {
    need(ANY)
    const opened: string[] = []
    for (const name of Object.keys(PROVIDERS).filter((one) => PROVIDERS[one]!.email)) {
      const { email, id } = await app.member()
      const browser = app.browser()
      const error = errorOf(await app.through(browser, name, { id: newId(), email }))
      const user = await browser.user()
      expect([name, error, user?.id, (await identities(id)).length]).toEqual(error ? [name, "account_exists", undefined, 0] : [name, null, id, 1])
      if (!error) opened.push(name)
    }
    expect(opened.sort()).toEqual(SURE.filter((name) => name in PROVIDERS))
  })

  test("links once, tells the owner, and knows the person by id after that", async () => {
    const { email, id, browser } = await app.member()
    const since = app.mail.mails.length
    const person = { id: newId(), email: email.toUpperCase(), name: "Somebody Else" }
    const visits = await Promise.all(Array.from({ length: 4 }, () => app.browser()).map(async (one) => [errorOf(await app.through(one, ONE, person)), (await one.user())?.id]))
    for (const [error, who] of visits) expect([error, who]).toEqual([null, id])
    expect(await identities(id)).toHaveLength(1)
    // Whoever had the address before may have chosen the password.
    expect((await app.mail.wait(email, since)).text).toMatch(new RegExp(`${called(ONE)} was linked[^]*A password can still open this account`))
    expect(await browser.user()).toMatchObject({ id, email, name: null, has_password: true, providers: [ONE] })
    const moved = app.browser()
    await app.through(moved, ONE, { id: person.id, email: newEmail("moved") })
    expect((await moved.user()).id).toBe(id)
    expect((await app.browser().signIn(email)).status).toBe(200)
  })

  test("stays shut when the provider doubts the address, or lies about it in another type", async () => {
    need(ANY)
    const { email, id } = await app.member()
    const doubts: [string, object][] = [
      ...SURE.map((name): [string, object] => [name, { verified: false }]),
      ["google", { set: { "claims.hd": undefined } }], // Verified once, but outside Gmail and Workspace: Google says that isn't enough.
      ["google", { set: { "claims.email_verified": "true" } }],
      ["discord", { set: { "user.verified": undefined } }],
      ["google", { set: { "claims.hd": "" } }],
      ["google", { set: { "claims.hd": true } }],
      ["microsoft", { set: { "claims.xms_edov": undefined, "claims.email_verified": true } }],
    ]
    for (const [name, person] of doubts.filter(([name]) => name in PROVIDERS)) {
      const browser = app.browser()
      expect([name, person, errorOf(await app.through(browser, name, { id: newId(), email, ...person }))]).toEqual([name, person, "account_exists"])
      expect(await browser.user()).toBeNull()
    }
    expect(await identities(id)).toHaveLength(0)
  })

  test("Google's own addresses, and those of its Workspace customers, are proof", async () => {
    const work = await app.member()
    const gmail = await app.member({ email: `ana.${newId()}@gmail.com` })
    const cases: [typeof work, object][] = [[work, {}], [gmail, { set: { "claims.hd": undefined } }]]
    for (const [{ email, id }, more] of cases) {
      const browser = app.browser()
      expect(errorOf(await app.through(browser, "google", { id: newId(), email, ...more }))).toBeNull()
      expect((await browser.user()).id).toBe(id)
    }
    const { email } = await app.member({ email: `ana.${newId()}@notgmail.com` })
    expect(errorOf(await app.through(app.browser(), "google", { id: newId(), email, set: { "claims.hd": undefined } }))).toBe("account_exists")
  })

  test("whoever proves the inbox gets the account to themselves", async () => {
    // An earlier holder of the address still has a Discord account with it, and was here first.
    const email = newEmail("moved-on")
    const squatting = { id: newId(), email }
    const squatter = app.browser()
    await app.through(squatter, "discord", squatting)
    expect(await squatter.user()).toMatchObject({ email, email_confirmed: true })
    const owner = app.browser()
    let since = app.mail.mails.length
    expect(errorOf(await app.through(owner, "github", { id: newId(), email }))).toBeNull()
    expect((await app.mail.wait(email, since)).text).toContain("Discord can still open this account")

    // No password for them: it would stay when Discord goes.
    since = app.mail.mails.length
    const refused = await squatter.post("/auth/password", { password: PASSWORD })
    expect([refused.status, refused.body.error.code]).toEqual([403, "confirm_email"])
    expect((await app.browser().signIn(email)).status).toBe(401)
    const { token } = linkIn(await app.mail.wait(email, since))!
    since = app.mail.mails.length
    expect((await owner.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect((await app.mail.wait(email, since)).text).toContain("and Discord unlinked")
    expect(await squatter.user()).toBeNull()
    expect(errorOf(await app.through(squatter, "discord", squatting))).toBe("account_exists")
    // What this browser came in with is its own.
    expect((await owner.signIn(email, OTHER_PASSWORD)).body.user.providers).toEqual(["github"])

    // From now on a reset leaves what the owner linked.
    expect(errorOf(await app.through(owner, "google", { id: newId(), email }, { link: true }))).toBeNull()
    const second = await app.link(owner, "/auth/reset-password", email)
    await owner.post("/auth/reset-password/finish", { token: second.token, password: PASSWORD })
    expect((await owner.signIn(email)).body.user.providers).toEqual(["github", "google"])
  })

  test("unlinking the earlier holder is enough too", async () => {
    const email = newEmail("moved-on")
    const squatting = { id: newId(), email }
    const squatter = app.browser()
    await app.through(squatter, "discord", squatting)
    const owner = app.browser()
    await app.through(owner, "github", { id: newId(), email })
    await squatter.post("/auth/password", { password: PASSWORD })
    expect((await owner.delete("/auth/providers/discord")).status).toBe(200)
    expect(await squatter.user()).toBeNull()
    expect((await app.browser().signIn(email)).status).toBe(401)
    expect(errorOf(await app.through(squatter, "discord", squatting))).toBe("account_exists")
  })

  test("unlinking puts out whoever copied the cookie, and makes nobody fresh again", async () => {
    const { browser, id } = await app.member()
    const theirs = { id: newId() }
    const thief = app.browser()
    for (const [name, value] of browser.jar) thief.jar.set(name, value)
    await app.through(thief, ONE, theirs, { link: true })
    await app.db`UPDATE auth_session SET created_at = created_at - 300 WHERE user_id = ${id}`
    const [before] = await app.sessions(id)
    expect((await browser.delete(`/auth/providers/${ONE}`)).status).toBe(200)
    expect((await browser.user()).id).toBe(id)
    expect(await thief.user()).toBeNull()
    const [after] = await app.sessions(id)
    expect([after.created_at, after.expires_at]).toEqual([before.created_at, before.expires_at])
  })

  test("a copied cookie that was put out changes nothing, not even with a request that is under way", async () => {
    for (let wait = 0; wait < 24; wait += 2) {
      const { browser } = await app.member()
      await app.through(browser, ONE, { id: newId(), email: null }, { link: true })
      const copy = app.browser()
      copy.jar = new Map(browser.jar)
      const changing = copy.post("/auth/password", { password: OTHER_PASSWORD })
      await Bun.sleep(wait)
      const unlinked = await browser.delete(`/auth/providers/${ONE}`)
      expect([unlinked.status, (await changing).status].sort()).toEqual([200, 401])
    }
  })

  test("signing out while a provider is taken out ends the session", async () => {
    const { browser, id } = await app.member()
    await app.through(browser, ONE, { id: newId(), email: null }, { link: true })
    const same = app.browser()
    same.jar = new Map(browser.jar)
    const sqlite = app.db.options.adapter === "sqlite"
    let left = false
    const both = await app.during((tx) => tx`UPDATE auth_account SET created_at = created_at WHERE user_id = ${id}`, async () => {
      const unlinked = browser.delete(`/auth/providers/${ONE}`)
      await (sqlite ? Bun.sleep(80) : until(() => app.waiting(), 5000))
      return Promise.all([unlinked, same.post("/auth/sign-out").finally(() => (left = true))])
    }, async () => left || app.waiting(2))
    const [unlink, out] = both.map((one) => one.status)
    expect(out).toBe(200)
    // The other way round, whoever unlinks is signed out by then.
    expect([200, 401]).toContain(unlink)
    expect(await identities(id)).toHaveLength(unlink === 200 ? 0 : 1)
    // The unlink gave it another token meanwhile. Whoever pressed "sign out" is out all the same. On SQLite a
    // server may not read the second request before the first is done, and then its cookie was replaced already.
    if (!sqlite) expect(await app.sessions(id)).toHaveLength(0)
  })

  test("a link to another email, asked for during a reset, does not outlive it", async () => {
    const late: string[] = []
    for (let i = 0; i < 30; i++) {
      const { email, browser } = await app.member()
      const { token } = await app.link(app.browser(), "/auth/reset-password", email)
      const reset = app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
      await Bun.sleep(8 + (i % 20) * 1.5)
      const theirs = newEmail("theirs")
      const asked = await browser.post("/auth/email", { email: theirs })
      expect((await reset).status).toBe(200)
      if (asked.status === 200) late.push(theirs)
    }
    // The link is made after the answer. All of them are by the time a later mail is here.
    await app.noMail("")
    for (const theirs of late) expect(await app.db`SELECT email FROM auth_token WHERE email = ${theirs}`).toHaveLength(0)
  })

  test("deleting the account and coming back does not end the owner's link", async () => {
    const email = newEmail("moved-on")
    const squatting = { id: newId(), email }
    const squatter = app.browser()
    await app.through(squatter, "discord", squatting)
    const owner = app.browser()
    const { token } = await app.link(owner, "/auth/reset-password", email)
    expect((await squatter.delete("/auth/user")).status).toBe(200)
    await app.through(squatter, "discord", squatting)
    expect((await squatter.user()).email).toBe(email)
    expect((await owner.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect(await squatter.user()).toBeNull()
    expect((await owner.signIn(email, OTHER_PASSWORD)).body.user.providers).toEqual([])
  })

  test("taking the owner's provider out does not end the owner's link", async () => {
    const email = newEmail("moved-on")
    const squatter = app.browser()
    await app.through(squatter, "discord", { id: newId(), email })
    const owner = app.browser()
    await app.through(owner, "github", { id: newId(), email })
    const { token } = await app.link(owner, "/auth/reset-password", email)
    expect((await squatter.delete("/auth/providers/github")).status).toBe(200)
    expect((await owner.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect(await squatter.user()).toBeNull()
    expect((await owner.signIn(email, OTHER_PASSWORD)).body.user.providers).toEqual([])
  })

  test("a link from before opens no account that someone else has proven since", async () => {
    const { email, browser } = await app.member()
    const { token } = await app.link(browser, "/auth/reset-password", email)
    expect((await browser.delete("/auth/user")).status).toBe(200)
    const next = await app.member({ email })
    expect((await app.browser().post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).body.error.code).toBe("invalid_token")
    expect((await next.browser.user()).id).toBe(next.id)
  })

  test("an earlier holder cannot take the account along to an address of their own", async () => {
    const email = newEmail("moved-on")
    const squatter = app.browser()
    await app.through(squatter, "discord", { id: newId(), email })
    const since = app.mail.mails.length
    const refused = await squatter.post("/auth/email", { email: newEmail("theirs") })
    expect([refused.status, refused.body.error.code]).toEqual([403, "confirm_email"])
    // Whoever has the inbox can, once they have shown it.
    const { token } = linkIn(await app.mail.wait(email, since))!
    const owner = app.browser()
    await owner.post("/auth/reset-password/finish", { token, password: PASSWORD })
    await owner.signIn(email)
    const change = await app.link(owner, "/auth/email", newEmail("next"))
    expect((await owner.post("/auth/email/finish", { token: change.token })).status).toBe(200)
  })

  test("the first reset keeps no provider that somebody swapped", async () => {
    const email = newEmail("moved-on")
    const owner = app.browser()
    await app.through(owner, ONE, { id: newId(), email })
    // Somebody who took the session puts their own account there in place of the owner's.
    const theirs = { id: newId(), email: newEmail("theirs") }
    await app.through(owner, "twitch", { id: newId(), email: newEmail() }, { link: true })
    expect((await owner.delete(`/auth/providers/${ONE}`)).status).toBe(200)
    expect(errorOf(await app.through(owner, ONE, theirs, { link: true }))).toBeNull()
    const { token } = await app.link(owner, "/auth/reset-password", email)
    expect((await owner.post("/auth/reset-password/finish", { token, password: PASSWORD })).status).toBe(200)
    expect((await owner.signIn(email)).body.user.providers).toEqual([])
  })

  test("what the owner unlinked does not link itself again", async () => {
    const { email, id, browser } = await app.member()
    const thief = { id: newId(), email }
    await app.through(app.browser(), ONE, thief)
    expect((await browser.delete(`/auth/providers/${ONE}`)).status).toBe(200)
    const { token } = await app.link(browser, "/auth/reset-password", email)
    expect((await browser.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
    expect(errorOf(await app.through(app.browser(), ONE, thief))).toBe("account_exists")
    expect(errorOf(await app.through(app.browser(), ONE, { id: newId(), email }))).toBe("account_exists")
    expect(await identities(id)).toHaveLength(0)

    // Not even after the email went away and came back.
    await browser.signIn(email, OTHER_PASSWORD)
    for (const next of [newEmail("other"), email]) {
      const { token } = await app.link(browser, "/auth/email", next)
      expect((await browser.post("/auth/email/finish", { token })).status).toBe(200)
    }
    expect(errorOf(await app.through(app.browser(), ONE, thief))).toBe("account_exists")
  })

  test("a second account of the same provider is not let in beside the first", async () => {
    const { email, id } = await app.member()
    await app.through(app.browser(), ONE, { id: newId(), email })
    const second = app.browser()
    expect(errorOf(await app.through(second, ONE, { id: newId(), email }))).toBe("account_exists")
    expect(await second.user()).toBeNull()
    expect(await identities(id)).toHaveLength(1)
  })

  test("the address must still be the account's", async () => {
    const { email: old, id, browser } = await app.member()
    const { token } = await app.link(browser, "/auth/email", newEmail("new"))
    await browser.post("/auth/email/finish", { token })
    const other = app.browser()
    await app.through(other, ONE, { id: newId(), email: old })
    expect((await other.user()).id).not.toBe(id)
  })

  test.skipIf(onlyRunning)("a GitLab of one's own is not sure of anything", async () => {
    need("gitlab")
    const own = await startApp({ GITLAB_DOMAIN: "git.example.com" })
    await moved("gitlab", "gitlab.com", "git.example.com", async () => {
      const { email } = await own.member()
      expect(errorOf(await own.through(own.browser(), "gitlab", { id: newId(), email }))).toBe("account_exists")
      const browser = own.browser()
      await own.through(browser, "gitlab", { id: newId(), email: newEmail() })
      expect((await browser.user()).email).toBeNull()
    })
  })

  test.skipIf(onlyRunning).each([
    ["gitlab", "gitlab.com", { GITLAB_DOMAIN: "git.example.com" }],
    ["oidc", "id.example.com", { OIDC_ISSUER: "https://git.example.com" }],
  ] as const)("the same id at another %s server is someone else", async (name, usual, changes) => {
    need(name)
    const own = await startApp()
    const person = { id: "7", email: null }
    const [before, after] = [own.browser(), own.browser()]
    await own.through(before, name, person)
    await own.restart(changes)
    await moved(name, usual, "git.example.com", async () => {
      expect(errorOf(await own.through(after, name, person))).toBeNull()
    })
    const [first, second] = [await before.user(), await after.user()]
    expect(second.id).not.toBe(first.id)
  })

  test.skipIf(onlyRunning)("a server that is not set any more is no way in", async () => {
    const own = await startApp()
    const browser = own.browser()
    await own.through(browser, "github", { id: newId(), email: null })
    await own.through(browser, "gitlab", { id: newId(), email: null }, { link: true })
    await own.restart({ GITLAB_DOMAIN: "git.example.com" })
    expect((await browser.delete("/auth/providers/github")).body.error?.code).toBe("last_way_in")
    expect((await browser.delete("/auth/providers/gitlab")).status).toBe(200)
  })

  test.skipIf(onlyRunning)("nor is another company's Microsoft", async () => {
    const own = await startApp()
    const browser = own.browser()
    await own.through(browser, "github", { id: newId(), email: null })
    await own.through(browser, "microsoft", { id: newId(), email: null }, { link: true })
    await own.restart({ MICROSOFT_TENANT: "99999999-2222-3333-4444-555555555555" })
    expect((await browser.delete("/auth/providers/github")).body.error?.code).toBe("last_way_in")
    await own.restart({ MICROSOFT_TENANT: "11111111-2222-3333-4444-555555555555" })
    expect((await browser.delete("/auth/providers/github")).status).toBe(200)
  })

  test.skipIf(onlyRunning)("a notice names only what still opens the account", async () => {
    const own = await startApp()
    const { email, browser } = await own.member()
    for (const name of ["github", "gitlab", "discord"]) await own.through(browser, name, { id: newId(), email: null }, { link: true })
    await own.restart({ GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined, GITLAB_DOMAIN: "git.example.com" })
    const { token } = await own.link(browser, "/auth/reset-password", email)
    const since = own.mail.mails.length
    await browser.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })
    await own.mail.wait(email, since, (mail) => mail.text.includes("\nDiscord can still open this account"))
    // They can still be seen, and taken out.
    expect((await browser.signIn(email, OTHER_PASSWORD)).body.user.providers).toEqual(["discord", "github", "gitlab"])
    expect((await browser.delete("/auth/providers/github")).status).toBe(200)
  })

  test.skipIf(onlyRunning)("one setting turns it off", async () => {
    const strict = await startApp({ AUTH_LINK_BY_EMAIL: "off" })
    const { email } = await strict.member()
    expect(errorOf(await strict.through(strict.browser(), ONE, { id: newId(), email }))).toBe("account_exists")
  })
})

describe("a password for someone who came with a provider", () => {
  test.skipIf(onlyRunning)("waits for no mail where none can come", async () => {
    const own = await startApp({ AUTH_CONFIRM_EMAIL: "off", SMTP_HOST: undefined, SMTP_PORT: undefined, SMTP_TLS: undefined, SMTP_FROM: undefined, AUTH_CODE_KEY: undefined })
    const browser = own.browser()
    await own.through(browser, ONE, { id: newId(), email: newEmail() })
    const answer = await browser.post("/auth/password", { password: PASSWORD })
    expect([answer.status, answer.body.error.code]).toEqual([404, "method_off"])
  })

  test("a new one keeps the provider that opened the session, and so does the first reset", async () => {
    const { email, id, browser } = await app.member()
    const person = { id: newId(), email: null }
    await app.through(browser, ONE, person, { link: true })
    await app.through(browser, ONE, person)
    expect((await browser.post("/auth/password", { password: OTHER_PASSWORD })).status).toBe(200)
    // As for an account from before anyone had to show the inbox.
    await app.db`UPDATE auth_user SET from_mail = 0 WHERE id = ${id}`
    const { token } = await app.link(browser, "/auth/reset-password", email)
    expect((await browser.post("/auth/reset-password/finish", { token, password: PASSWORD })).status).toBe(200)
    expect((await browser.signIn(email)).body.user.providers).toEqual([ONE])
  })

  test("needs the inbox once, and keeps the provider this browser came in with", async () => {
    const [email, person] = [newEmail(), { id: newId() }]
    const browser = app.browser()
    await app.through(browser, ONE, { ...person, email })
    const since = app.mail.mails.length
    expect((await browser.post("/auth/password", { password: PASSWORD })).body.error.code).toBe("confirm_email")
    const { token } = linkIn(await app.mail.wait(email, since))!
    expect((await browser.post("/auth/reset-password/finish", { token, password: PASSWORD })).status).toBe(200)
    expect((await browser.signIn(email)).body.user).toMatchObject({ has_password: true, providers: [ONE] })
    expect((await browser.post("/auth/password", { password: OTHER_PASSWORD })).status).toBe(200)
    const again = app.browser()
    expect(errorOf(await app.through(again, ONE, { ...person, email }))).toBeNull()
  })

  test("a browser that is not signed in keeps nothing", async () => {
    const [email, person] = [newEmail(), { id: newId() }]
    await app.through(app.browser(), ONE, { ...person, email })
    const { token } = await app.link(app.browser(), "/auth/reset-password", email)
    // Nor one that is signed in as somebody else.
    const other = app.browser()
    await app.through(other, ONE, { id: newId(), email: newEmail() })
    expect((await other.post("/auth/reset-password/finish", { token, password: PASSWORD })).status).toBe(200)
    expect((await app.browser().signIn(email)).body.user.providers).toEqual([])
  })
})

describe("a provider that proves no email", () => {
  test("makes an account without one, and the address it claimed stays free", async () => {
    const claimed = newEmail("claimed")
    const browser = app.browser()
    expect(errorOf(await app.through(browser, ONE, { id: newId(), email: claimed, verified: false }))).toBeNull()
    expect(await browser.user()).toMatchObject({ email: null, email_confirmed: false, providers: [ONE] })
    expect(await app.everything()).not.toContain(claimed)
    expect((await app.member({ email: claimed })).email).toBe(claimed)
  })

  test("a proven email comes later, and a password only after it", async () => {
    const browser = app.browser()
    const person = { id: newId(), email: null }
    await app.through(browser, ONE, person)
    const { id } = await browser.user()
    const early = await browser.post("/auth/password", { password: PASSWORD })
    expect([early.status, early.body.error.code]).toEqual([409, "no_email"])
    expect((await browser.delete(`/auth/providers/${ONE}`)).body.error.code).toBe("last_way_in")

    const email = newEmail()
    const { token } = await app.link(browser, "/auth/email", email)
    expect((await browser.post("/auth/email/finish", { token })).body.user).toMatchObject({ id, email, email_confirmed: true })
    expect((await browser.post("/auth/password", { password: PASSWORD })).status).toBe(200)
    expect((await app.browser().signIn(email)).body.user.id).toBe(id)

    // Nobody else ever had this account, so a reset takes nothing out.
    const reset = await app.link(browser, "/auth/reset-password", email)
    await browser.post("/auth/reset-password/finish", { token: reset.token, password: OTHER_PASSWORD })
    expect((await browser.signIn(email, OTHER_PASSWORD)).body.user.providers).toEqual([ONE])
  })

  test("two first visits at once make one account", async () => {
    const person = { id: newId(), email: null }
    const errors = await Promise.all(Array.from({ length: 4 }, async () => errorOf(await app.through(app.browser(), ONE, person))))
    expect(errors).toEqual([null, null, null, null])
    expect(await app.db`SELECT u.id FROM auth_user u JOIN auth_account i ON i.user_id = u.id WHERE i.provider_user_id = ${person.id}`).toHaveLength(1)
    expect(await app.db`SELECT id FROM auth_user WHERE email IS NULL AND id NOT IN (SELECT user_id FROM auth_account)`).toHaveLength(0)
  })
})

describe("linking from the account page", () => {
  test("an account deleted while it starts is simply signed out", async () => {
    need(ANY)
    const { browser, id } = await app.member()
    const answer = await app.during((tx) => tx`DELETE FROM auth_user WHERE id = ${id}`, () => browser.post(`/auth/providers/${ANY}`))
    expect([answer.status, answer.body.error?.code]).toEqual([401, "signed_out"])
  })

  test("takes another email too, signs in with it, and can be undone", async () => {
    const { browser, email, id } = await app.member()
    const person = { id: newId(), email: newEmail("work"), verified: false }
    const token = browser.token
    const since = app.mail.mails.length
    expect(errorOf(await app.through(browser, ONE, person, { link: true, redirect_url: "/settings" }))).toBeNull()
    expect(browser.token).toBe(token!)
    await app.mail.wait(email, since)
    const again = app.browser()
    await app.through(again, ONE, person)
    expect(await again.user()).toMatchObject({ id, email, providers: [ONE] })

    // Not twice, and not somebody else's.
    expect(errorOf(await app.through(browser, ONE, person, { link: true }))).toBeNull()
    expect(errorOf(await app.through(browser, ONE, { id: newId(), email }, { link: true, redirect_url: "/settings?a=1" }))).toBe("already_linked")
    const stranger = (await app.member()).browser
    const theirs = await app.through(stranger, ONE, person, { link: true, redirect_url: "/settings?a=1" })
    expect(theirs.headers.get("location")).toMatch(/\/settings\?a=1&error=already_linked$/)

    // Unlinking puts out whoever came in with it.
    expect((await browser.delete(`/auth/providers/${ONE}`)).status).toBe(200)
    expect(await again.user()).toBeNull()
    expect((await browser.user()).providers).toEqual([])
    expect((await browser.delete(`/auth/providers/${ONE}`)).status).toBe(404)
  })

  test("a link started by one account cannot end in another", async () => {
    const first = await app.member()
    const second = await app.member()
    const start = await first.browser.leave(ANY, { link: true })
    const callback = app.providers.approve(start.url, { id: newId(), email: first.email })
    await first.browser.signIn(second.email)
    expect(errorOf(await first.browser.visit(callback))).toBe("sign_in_expired")
    expect((await first.browser.user()).providers).toEqual([])
  })
})

// SQLite writes one at a time, so nothing can come in between there.
test.skipIf(onSqlite)("a link removed while its provider is coming back opens nothing", async () => {
  const person = { id: newId(), email: newEmail() }
  const { browser, id } = await app.member()
  await app.through(browser, ANY, person, { link: true })
  const other = app.browser()
  const start = await other.leave(ANY, {})
  const url = app.providers.approve(start.url, person)
  let coming!: ReturnType<typeof other.visit>
  await app.db.begin(async (tx) => {
    await tx`UPDATE auth_user SET updated_at = updated_at WHERE id = ${id}`
    coming = other.visit(url)
    if (!(await until(() => app.waiting()))) throw new Error("The callback does not update the user's row first")
    await tx`DELETE FROM auth_account WHERE provider <> 'password' AND user_id = ${id}`
  })
  expect(new URL((await coming).headers.get("location")!).searchParams.get("error")).toBe("sign_in_failed")
  expect(await other.user()).toBeNull()
})
