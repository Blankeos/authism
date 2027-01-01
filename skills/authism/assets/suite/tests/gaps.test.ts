// What a fresh pair of eyes broke without any other test noticing.
import { expect, test } from "../lib/check"
import { translate } from "../lib/config"
import { PASSWORD, newEmail, newId, now, onlyRunning, startApp, withOrganizations } from "../lib/harness"
import { ONE, called, need } from "../lib/providers"

const app = await startApp()

test("every digit of a code is a surprise", async () => {
  const codes = await Promise.all(Array.from({ length: 12 }, () => app.code(app.browser(), newEmail())))
  for (let place = 0; place < 8; place++) expect([place, new Set(codes.map((code) => code[place])).size]).not.toEqual([place, 1])
})

test("the link to a new email is good for an hour", async () => {
  const [{ browser, id }, email] = [await app.member(), newEmail("next")]
  await app.link(browser, "/auth/email", email)
  const [{ expires_at }] = await app.db`SELECT expires_at FROM auth_token WHERE user_id = ${id} AND purpose = 'change_email'`
  expect(Math.abs(Number(expires_at) - now() - 3600)).toBeLessThan(60)
})

test("the owner hears that a provider was unlinked", async () => {
  need(ONE)
  const { browser, email } = await app.member()
  await app.through(browser, ONE, { id: newId(), email }, { link: true })
  const since = app.mail.mails.length
  expect((await browser.delete(`/auth/providers/${ONE}`)).status).toBe(200)
  expect((await app.mail.wait(email, since, (mail) => mail.text.includes("unlinked"))).text).toContain(called(ONE))
})

test("when something breaks, the answer doesn't say what", async () => {
  const { email } = await app.member()
  const sent = translate("POST", "/auth/sign-in", { email, password: PASSWORD })
  await app.failing("INSERT", "auth_session", async () => {
    const answer = await fetch(app.base + sent.path, {
      method: "POST", headers: { "content-type": "application/json", origin: app.origin, "x-forwarded-for": "10.9.8.7" }, body: JSON.stringify(sent.json),
    })
    const text = await answer.text()
    expect([answer.status, JSON.parse(text).error.code]).toEqual([500, "internal"])
    expect(text).not.toMatch(/pretend|trouble|auth_|insert/i)
  })
})

test.skipIf(!withOrganizations || onlyRunning)("an owner who steps down at that moment can't delete the organization any more", async () => {
  const app = await startApp({ AUTH_ORGANIZATIONS: "on" })
  const { browser, id } = await app.member()
  const other = await app.member()
  const place = (await browser.post("/auth/organizations", { name: "Team" })).body.organization.id
  await app.db`INSERT INTO auth_member (organization_id, user_id, role, created_at) VALUES (${place}, ${other.id}, 'owner', ${now()})`
  const answer = await app.during(async (tx) => {
    await tx`UPDATE auth_organization SET updated_at = updated_at + 1 WHERE id = ${place}`
    await tx`UPDATE auth_member SET role = 'admin' WHERE organization_id = ${place} AND user_id = ${id}`
  }, () => browser.delete(`/auth/organizations/${place}`))
  expect([answer.status, answer.body.error?.code]).toEqual([403, "not_allowed"])
  expect(await app.db`SELECT id FROM auth_organization WHERE id = ${place}`).toHaveLength(1)
})
