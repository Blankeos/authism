// An app keeps only the providers it chose, perhaps none. This starts it with the settings of all of them.
import { expect, test } from "../lib/check"
import { OTHER_PASSWORD, newId, onlyRunning, startApp } from "../lib/harness"
import { ALL, PROVIDERS, providerSettings } from "../lib/providers"

const chosen = Object.keys(PROVIDERS)
/** In the app, and not on the list the command was given: it says so by itself. */
const more = process.env.AUTHISM_MORE?.split(",") ?? []
const left = Object.keys(ALL).find((name) => ![...chosen, ...more].includes(name)) ?? "nobody"

const { AUTH_TEST_PROVIDERS, ...all } = providerSettings("", ALL)
const app = await startApp(all)

test.skipIf(onlyRunning)("only the chosen providers are there", async () => {
  const { browser } = await app.member()
  const { providers } = (await browser.get("/auth/methods")).body
  const inOrder = (list: any[]) => list.toSorted((a, b) => (a.id < b.id ? -1 : 1))
  expect(inOrder(providers.filter((one: any) => !more.includes(one.id)))).toEqual(inOrder(chosen.map((id) => ({ id, name: PROVIDERS[id]!.name }))))
  for (const name of chosen) {
    const visitor = app.browser()
    await app.through(visitor, name, { id: newId(), email: null })
    expect([name, (await visitor.user())?.providers]).toEqual([name, [name]])
  }
  for (const answer of [await browser.click(`/auth/sign-in/${left}`), await browser.post(`/auth/providers/${left}`), await browser.visit(`/auth/sign-in/${left}/callback?code=x&state=y`)])
    expect([answer.status, answer.body.error.code]).toEqual([404, "not_found"])
})

test("one that was taken off the list opens nothing, and can be unlinked", async () => {
  const { email, browser, id } = await app.member()
  await app.db`INSERT INTO auth_account (provider, provider_user_id, user_id, created_at) VALUES (${left}, ${newId()}, ${id}, 1)`
  expect((await browser.user()).providers).toEqual([left])
  const { token } = await app.link(browser, "/auth/reset-password", email)
  const since = app.mail.mails.length
  expect((await browser.post("/auth/reset-password/finish", { token, password: OTHER_PASSWORD })).status).toBe(200)
  expect((await app.mail.wait(email, since)).text).not.toContain("can still open")
  await browser.signIn(email, OTHER_PASSWORD)
  expect((await browser.delete(`/auth/providers/${left}`)).status).toBe(200)
  expect((await browser.user()).providers).toEqual([])
})
