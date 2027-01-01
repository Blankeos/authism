import { describe, expect, test } from "../lib/check"
import { type App, type Browser, OTHER_PASSWORD, PASSWORD, linkIn, newEmail, newId, now, onlyRunning, startApp, tryToStart, withOrganizations } from "../lib/harness"

const codeOf = (answer: { status: number; body: any }) => (answer.status === 200 ? 200 : answer.body?.error?.code)
type Someone = { browser: Browser; id: string; email: string }

describe.skipIf(!withOrganizations || onlyRunning)("organizations", async () => {
  const app: App = withOrganizations && !onlyRunning ? await startApp({ AUTH_ORGANIZATIONS: "on" }) : (undefined as never)

  async function found(owner: Someone, name = "Harbour Lights") {
    const { body } = await owner.browser.post("/auth/organizations", { name })
    return `/auth/organizations/${body.organization.id}`
  }
  async function invite(by: Someone, place: string, email: string, role = "member") {
    const since = app.mail.mails.length
    const asked = await by.browser.post(`${place}/invitations`, { email, role })
    if (asked.status !== 200) throw new Error(`The invitation was refused: ${asked.text}`)
    const { token } = linkIn(await app.mail.wait(email, since, (mail) => mail.text.includes("/invitation#")))!
    app.secret(token)
    return { token, id: asked.body.invitation.id as string }
  }
  const accept = (who: Someone, token: string) => who.browser.post("/auth/invitation/finish", { token })
  async function join(by: Someone, place: string, role = "member") {
    const who = await app.member()
    const { token } = await invite(by, place, who.email, role)
    expect((await accept(who, token)).body.organization.role).toBe(role)
    return who
  }
  /** One organization with everyone in it. */
  async function team() {
    const owner = await app.member()
    const place = await found(owner)
    const [admin, member] = [await join(owner, place, "admin"), await join(owner, place)]
    return { owner, admin, member, place, stranger: await app.member() }
  }
  const owners = async (place: string) =>
    (await app.db`SELECT user_id FROM auth_member WHERE organization_id = ${place.split("/").at(-1)!} AND role = 'owner'`).length

  test("whoever makes one owns it, and it is listed for its members only", async () => {
    const { owner, member, stranger, place } = await team()
    expect((await app.browser().get("/auth/methods")).body.organizations).toBe(true)
    const [mine] = (await owner.browser.get("/auth/organizations")).body.organizations
    expect(mine).toEqual({ id: place.split("/").at(-1), name: "Harbour Lights", role: "owner", created_at: expect.any(Number) })
    expect((await member.browser.get("/auth/organizations")).body.organizations).toMatchObject([{ id: mine.id, role: "member" }])
    expect((await stranger.browser.get("/auth/organizations")).body.organizations).toEqual([])
    const { members } = (await member.browser.get(`${place}/members`)).body
    expect(members.map((one: any) => [one.id, one.role])).toContainEqual([owner.id, "owner"])
    expect(Object.keys(members[0]).sort()).toEqual(["created_at", "email", "email_confirmed", "id", "name", "picture", "role"])
    for (const name of ["", " ", "x".repeat(101), "two\nlines"]) expect(codeOf(await owner.browser.post(place, { name }))).toBe("invalid_request")
  })

  test("an id that can't be one is nowhere, signed in or not", async () => {
    const { owner, place } = await team()
    for (const browser of [owner.browser, app.browser()])
      for (const [method, path] of [["GET", "/auth/organizations/no.such.id"], ["DELETE", "/auth/organizations/no.such.id"], ["GET", "/auth/organizations/no.such.id/members"], ["DELETE", `${place}/members/no.such.id`], ["DELETE", `${place}/invitations/no.such.id`]] as const) {
        const { status, body } = await browser.send(method, path)
        expect([path, status, body.error.code]).toEqual([path, 404, "not_found"])
      }
  })

  test("from outside it looks like one that doesn't exist, whatever is asked", async () => {
    const { owner, member, stranger, place } = await team()
    const { id } = await invite(owner, place, newEmail())
    const own = await found(stranger)
    const asks = (at: string) => [
      ["GET", at], ["POST", at, { name: "Mine now" }], ["DELETE", at], ["GET", `${at}/members`],
      ["POST", `${at}/members/${member.id}`, { role: "admin" }], ["DELETE", `${at}/members/${member.id}`],
      ["GET", `${at}/invitations`], ["POST", `${at}/invitations`, { email: newEmail(), role: "member" }], ["DELETE", `${at}/invitations/${id}`],
    ] as const
    for (const [method, path, json] of [...asks(place), ...asks("/auth/organizations/nothere")]) {
      expect([method, path, codeOf(await stranger.browser.send(method, path, method === "GET" ? {} : { json: json ?? {} }))]).toEqual([method, path, "not_found"])
      expect(codeOf(await app.browser().send(method, path, method === "GET" ? {} : { json: json ?? {} }))).toBe("signed_out")
    }
    // Nor by naming someone else's things at one's own organization.
    expect(codeOf(await stranger.browser.delete(`${own}/invitations/${id}`))).toBe("not_found")
    expect(codeOf(await stranger.browser.delete(`${own}/members/${member.id}`))).toBe("not_found")
    expect(codeOf(await stranger.browser.post(`${own}/members/${member.id}`, { role: "member" }))).toBe("not_found")
    expect((await owner.browser.get(`${place}/invitations`)).body.invitations).toHaveLength(1)
  })

  test("nobody does more than their role, or hands out more", async () => {
    const { owner, admin, member, place } = await team()
    const second = await join(owner, place, "owner")
    const waiting = await invite(owner, place, newEmail(), "owner")
    const ask = async (who: Someone, method: string, path: string, json: object = {}) => codeOf(await who.browser.send(method, place + path, method === "GET" ? {} : { json }))
    const email = newEmail()
    // A member only looks.
    expect(await ask(member, "GET", "/invitations")).toBe("not_allowed")
    expect(await ask(member, "POST", "", { name: "Ours" })).toBe("not_allowed")
    expect(await ask(member, "POST", "/invitations", { email, role: "member" })).toBe("not_allowed")
    expect(await ask(member, "POST", `/members/${member.id}`, { role: "admin" })).toBe("not_allowed")
    expect(await ask(member, "DELETE", `/members/${admin.id}`)).toBe("not_allowed")
    expect(await ask(member, "DELETE", `/invitations/${waiting.id}`)).toBe("not_allowed")
    // An admin stops below the owners.
    expect(await ask(admin, "POST", "/invitations", { email, role: "owner" })).toBe("not_allowed")
    expect(await ask(admin, "POST", `/members/${admin.id}`, { role: "owner" })).toBe("not_allowed")
    expect(await ask(admin, "POST", `/members/${second.id}`, { role: "member" })).toBe("not_allowed")
    expect(await ask(admin, "DELETE", `/members/${second.id}`)).toBe("not_allowed")
    expect(await ask(admin, "DELETE", `/invitations/${waiting.id}`)).toBe("not_allowed")
    expect(await ask(admin, "DELETE", "")).toBe("not_allowed")
    expect(await ask(admin, "POST", "/invitations", { email, role: "boss" })).toBe("invalid_request")
    expect((await owner.browser.get(`${place}/invitations`)).body.invitations).toHaveLength(1)
    // What they may.
    expect(await ask(admin, "POST", "", { name: "Harbour Lights Ltd" })).toBe(200)
    expect(await ask(admin, "POST", `/members/${member.id}`, { role: "admin" })).toBe(200)
    expect(await ask(admin, "DELETE", `/members/${member.id}`)).toBe(200)
    expect(await ask(member, "GET", "")).toBe("not_found")
  })

  test("what touches an owner takes a fresh sign-in", async () => {
    const { owner, member, place } = await team()
    const second = await join(owner, place, "owner")
    await app.age(owner.id, 660)
    await app.age(member.id, 660)
    // The role is looked at first, and what was typed comes last.
    expect(codeOf(await member.browser.delete(place))).toBe("not_allowed")
    expect(codeOf(await member.browser.post(`${place}/invitations`, { email: "no email", role: "owner" }))).toBe("not_allowed")
    expect(codeOf(await owner.browser.delete(`${place}/members/${second.id}`))).toBe("sign_in_again")
    expect(codeOf(await owner.browser.post(`${place}/members/${member.id}`, { role: "owner" }))).toBe("sign_in_again")
    expect(codeOf(await owner.browser.post(`${place}/invitations`, { email: newEmail(), role: "owner" }))).toBe("sign_in_again")
    expect(codeOf(await owner.browser.delete(`${place}/members/${owner.id}`))).toBe("sign_in_again")
    expect(codeOf(await owner.browser.delete(place))).toBe("sign_in_again")
    expect(codeOf(await owner.browser.post(`${place}/members/${member.id}`, { role: "admin" }))).toBe(200)
  })

  test("the last owner can't go, step down or delete the account", async () => {
    const { owner, member, place } = await team()
    expect(codeOf(await owner.browser.delete(`${place}/members/${owner.id}`))).toBe("last_owner")
    expect(codeOf(await owner.browser.post(`${place}/members/${owner.id}`, { role: "admin" }))).toBe("last_owner")
    expect(codeOf(await owner.browser.delete("/auth/user"))).toBe("last_owner")
    expect((await owner.browser.get(place)).body.organization.role).toBe("owner")
    expect(codeOf(await member.browser.delete(`${place}/members/${member.id}`))).toBe(200)
    expect(codeOf(await member.browser.delete("/auth/user"))).toBe(200)
    expect(codeOf(await owner.browser.delete(place))).toBe(200)
    expect(codeOf(await owner.browser.delete("/auth/user"))).toBe(200)
  })

  test("two owners who leave at the same moment leave one", async () => {
    for (let round = 0; round < 8; round++) {
      const a = await app.member()
      const place = await found(a)
      const b = await join(a, place, "owner")
      // Leaving, stepping down and deleting the account, against each other.
      const go = (who: Someone, how: number) =>
        how === 0 ? who.browser.delete(`${place}/members/${who.id}`)
          : how === 1 ? who.browser.post(`${place}/members/${who.id}`, { role: "member" })
            : who.browser.delete("/auth/user")
      const answers = await Promise.all([go(a, round % 3), go(b, (round >> 1) % 3)])
      expect(answers.map(codeOf).sort()).toEqual([200, "last_owner"])
      expect(await owners(place)).toBe(1)
    }
  })

  test("deleting an account while it makes an organization leaves none without an owner", async () => {
    for (let round = 0; round < 10; round++) {
      const who = await app.member()
      await Promise.all([who.browser.post("/auth/organizations", { name: "Short" }), Bun.sleep(round % 4).then(() => who.browser.delete("/auth/user"))])
    }
    expect(await app.db`SELECT id FROM auth_organization WHERE id NOT IN (SELECT organization_id FROM auth_member WHERE role = 'owner')`).toHaveLength(0)
  })

  test("an invitation works once, for the address it was sent to", async () => {
    const { owner, stranger, place } = await team()
    const guest = await app.member()
    const { token } = await invite(owner, place, guest.email, "admin")
    expect((await app.browser().post("/auth/invitation", { token })).body).toEqual({ email: guest.email, role: "admin", organization: { name: "Harbour Lights" } })
    expect(codeOf(await accept({ ...guest, browser: app.browser() }, token))).toBe("signed_out")
    expect(codeOf(await accept(stranger, token))).toBe("other_email")
    // The other one's try used nothing up, and of many at once, one gets in.
    const tries = await Promise.all(Array.from({ length: 4 }, () => accept(guest, token)))
    expect(tries.map(codeOf).sort()).toEqual([200, "invalid_token", "invalid_token", "invalid_token"])
    expect(codeOf(await guest.browser.get(place))).toBe(200)
    // Not a way back in.
    await owner.browser.delete(`${place}/members/${guest.id}`)
    expect(codeOf(await accept(guest, token))).toBe("invalid_token")
    expect(codeOf(await guest.browser.get(place))).toBe("not_found")
  })

  test("only a hash of it is kept, it ends after a week, and the mail says nothing a stranger typed", async () => {
    const owner = await app.member()
    const place = await found(owner, "Win a prize at evil.example")
    const guest = await app.member()
    const { token, id } = await invite(owner, place, guest.email)
    const [row] = await app.db`SELECT * FROM auth_invitation WHERE id = ${id}`
    expect(Math.abs(row.expires_at - now() - 7 * 86400)).toBeLessThan(60)
    expect(JSON.stringify(row)).not.toContain(token)
    expect((await owner.browser.get(`${place}/invitations`)).text).not.toContain(row.token_hash)
    const mail = app.mail.mails.findLast((one) => one.to === guest.email)!
    expect(mail.subject + mail.text + mail.html).not.toContain("evil.example")
    await app.db`UPDATE auth_invitation SET expires_at = ${now() - 1} WHERE id = ${id}`
    expect(codeOf(await accept(guest, token))).toBe("invalid_token")
    expect(codeOf(await app.browser().post("/auth/invitation", { token }))).toBe("invalid_token")
  })

  test("a new invitation ends the one before, and one taken back opens nothing", async () => {
    const { owner, admin, member, place } = await team()
    const guest = await app.member()
    const first = await invite(owner, place, guest.email, "admin")
    const second = await invite(owner, place, guest.email)
    expect(codeOf(await accept(guest, first.token))).toBe("invalid_token")
    expect(codeOf(await admin.browser.delete(`${place}/invitations/${second.id}`))).toBe(200)
    expect(codeOf(await accept(guest, second.token))).toBe("invalid_token")
    expect(codeOf(await owner.browser.post(`${place}/invitations`, { email: member.email, role: "admin" }))).toBe("already_member")
    // An admin can't swap an owner's invitation for a lesser one.
    await invite(owner, place, guest.email, "owner")
    expect(codeOf(await admin.browser.post(`${place}/invitations`, { email: guest.email, role: "member" }))).toBe("not_allowed")
  })

  test("whoever is taken out or steps down leaves no invitation behind", async () => {
    const { owner, admin, place } = await team()
    const guest = await app.member()
    const { token } = await invite(admin, place, guest.email, "admin")
    await owner.browser.post(`${place}/members/${admin.id}`, { role: "member" })
    expect(codeOf(await accept(guest, token))).toBe("invalid_token")
    await owner.browser.post(`${place}/members/${admin.id}`, { role: "admin" })
    const next = await invite(admin, place, guest.email, "admin")
    await owner.browser.delete(`${place}/members/${admin.id}`)
    expect(codeOf(await accept(guest, next.token))).toBe("invalid_token")
  })

  test("whoever is taken out can't use an invitation that waited for their new address", async () => {
    const { owner, admin, place } = await team()
    const work = newEmail("work")
    const { token } = await invite(owner, place, work, "admin")
    const change = await app.link(admin.browser, "/auth/email", work)
    expect((await admin.browser.post("/auth/email/finish", { token: change.token })).status).toBe(200)
    await owner.browser.delete(`${place}/members/${admin.id}`)
    expect(codeOf(await accept(admin, token))).toBe("invalid_token")
  })

  test("an invitation outlives the account that has its address", async () => {
    const [owner, guest] = [await app.member(), await app.member()]
    const { token } = await invite(owner, await found(owner), guest.email)
    expect((await guest.browser.delete("/auth/user")).status).toBe(200)
    expect(codeOf(await accept(await app.member({ email: guest.email }), token))).toBe(200)
  })

  test("a reset ends the invitations that were sent from the account", async () => {
    const [owner, guest] = [await app.member(), await app.member()]
    const { token } = await invite(owner, await found(owner), guest.email, "owner")
    const reset = await app.link(app.browser(), "/auth/reset-password", owner.email)
    expect((await app.browser().post("/auth/reset-password/finish", { token: reset.token, password: OTHER_PASSWORD })).status).toBe(200)
    expect(codeOf(await accept(guest, token))).toBe("invalid_token")
  })

  test("an old sign-in can't take out someone who becomes an owner at that moment", async () => {
    for (let round = 0; round < 12; round++) {
      const owner = await app.member()
      const place = await found(owner)
      const [second, admin] = [await join(owner, place, "owner"), await join(owner, place, "admin")]
      await app.age(owner.id, 660)
      const answers = await Promise.all([
        second.browser.post(`${place}/members/${admin.id}`, { role: "owner" }),
        owner.browser.delete(`${place}/members/${admin.id}`),
      ])
      expect([[200, "sign_in_again"], ["not_found", 200]]).toContainEqual(answers.map(codeOf))
    }
  })

  test("an organization that lost its owner while this was off keeps nobody in", async () => {
    const { owner, member, place } = await team()
    await app.db`DELETE FROM auth_member WHERE user_id = ${owner.id}`
    expect(await owners(place)).toBe(0)
    expect(codeOf(await member.browser.delete("/auth/user"))).toBe(200)
  })

  test("an admin who is taken out at that moment changes nothing any more", async () => {
    for (let round = 0; round < 8; round++) {
      const owner = await app.member()
      const place = await found(owner)
      const [admin, friend] = [await join(owner, place, "admin"), newEmail("friend")]
      const [out, asked] = await Promise.all([
        owner.browser.delete(`${place}/members/${admin.id}`),
        admin.browser.post(`${place}/invitations`, { email: friend, role: "admin" }),
      ])
      expect(out.status).toBe(200)
      expect([200, "not_found"]).toContain(codeOf(asked))
      expect((await owner.browser.get(`${place}/invitations`)).body.invitations).toEqual([])
    }
  })

  test("invitations and new organizations are counted", async () => {
    const owner = await app.member()
    const place = await found(owner)
    const email = newEmail()
    const ask = (to: string) => owner.browser.post(`${place}/invitations`, { email: to, role: "member" }).then(codeOf)
    for (let i = 0; i < 5; i++) expect(await ask(email)).toBe(200)
    expect(await ask(email)).toBe("too_many_requests")
    // Another organization is no way round it.
    expect(codeOf(await owner.browser.post(`${await found(owner)}/invitations`, { email, role: "member" }))).toBe("too_many_requests")
    const before = await app.db`SELECT key, count FROM auth_limit WHERE key LIKE 'invite_address:%' ORDER BY count DESC`
    await app.db`UPDATE auth_limit SET count = 100 WHERE key LIKE 'invite_address:%'`
    expect(await ask(newEmail())).toBe("too_many_requests")
    expect(before.length).toBeGreaterThan(0)
    await app.db`DELETE FROM auth_limit WHERE key LIKE 'invite_address:%'`
    await app.db`UPDATE auth_limit SET count = 50 WHERE key = ${`invite:${owner.id}`}`
    expect(await ask(newEmail())).toBe("too_many_requests")
    await app.db`UPDATE auth_limit SET count = 20 WHERE key = ${`organization:${owner.id}`}`
    expect(codeOf(await owner.browser.post("/auth/organizations", { name: "One more" }))).toBe("too_many_requests")
  })
})

describe.skipIf(!withOrganizations || onlyRunning)("organizations with other settings", () => {
  test("an address nobody proved accepts nothing and invites nobody", async () => {
    const app = await startApp({ AUTH_ORGANIZATIONS: "on", AUTH_CONFIRM_EMAIL: "off" })
    const [taken, email] = [newEmail(), newEmail()]
    const [squatter, host, owner] = [app.browser(), app.browser(), app.browser()]
    const placeOf = async (browser: Browser) => `/auth/organizations/${(await browser.post("/auth/organizations", { name: "Team" })).body.organization.id}`
    await squatter.post("/auth/sign-up", { email: taken, password: PASSWORD })
    expect(codeOf(await squatter.post(`${await placeOf(squatter)}/invitations`, { email: newEmail(), role: "member" }))).toBe("confirm_email")

    await host.post("/auth/sign-in/code/finish", { code: await app.code(host, email) })
    const since = app.mail.mails.length
    await host.post(`${await placeOf(host)}/invitations`, { email: taken, role: "member" })
    const { token } = linkIn(await app.mail.wait(taken, since, (mail) => mail.text.includes("/invitation#")))!
    expect(codeOf(await squatter.post("/auth/invitation/finish", { token }))).toBe("confirm_email")
    await owner.post("/auth/sign-in/code/finish", { code: await app.code(owner, taken) })
    expect(codeOf(await owner.post("/auth/invitation/finish", { token }))).toBe(200)
  })

  test("without mail nobody is invited, whatever was typed", async () => {
    const app = await startApp({ AUTH_ORGANIZATIONS: "on", AUTH_CONFIRM_EMAIL: "off", SMTP_HOST: undefined, SMTP_PORT: undefined, SMTP_TLS: undefined, SMTP_FROM: undefined, AUTH_CODE_KEY: undefined })
    for (const json of [{}, { email: newEmail(), role: "boss" }]) expect(codeOf(await app.browser().post("/auth/organizations/x/invitations", json))).toBe("method_off")
    // One from before, to an address that nobody proved. Nothing can be sent, and a link in the log would open the account.
    const [browser, email, token, place] = [app.browser(), newEmail(), "t".repeat(43), newId()]
    const { user } = (await browser.post("/auth/sign-up", { email, password: PASSWORD })).body
    await app.db`INSERT INTO auth_organization (id, name, created_at, updated_at) VALUES (${place}, 'Team', ${now()}, ${now()})`
    await app.db`INSERT INTO auth_invitation (id, token_hash, organization_id, email, role, invited_by, created_at, expires_at)
      VALUES (${newId()}, ${new Bun.CryptoHasher("sha256").update(token).digest("hex")}, ${place}, ${email}, 'member', ${user.id}, ${now()}, ${now() + 600})`
    expect(codeOf(await browser.post("/auth/invitation/finish", { token }))).toBe("confirm_email")
    // Stopped, it has done and said all there was.
    await app.leave()
    expect(app.output).not.toContain("#token=")
  })

  test("switched off there is nothing, and only on or off will do", async () => {
    const app = await startApp()
    const { browser } = await app.member()
    for (const path of ["/auth/organizations", "/auth/organizations/x/members"]) expect(codeOf(await browser.get(path))).toBe("method_off")
    for (const path of ["/auth/organizations", "/auth/invitation", "/auth/invitation/finish"])
      expect(codeOf(await browser.post(path, { name: "Team", token: newId() }))).toBe("method_off")
    expect((await browser.delete("/auth/user")).status).toBe(200)
    const { code, output } = await tryToStart({ AUTH_ORGANIZATIONS: "yes" })
    expect([code === null, output.includes("AUTH_ORGANIZATIONS")]).toEqual([false, true])
  })
})
