// An app keeps only the providers it chose, perhaps none. This starts it with the settings of all of them.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { OTHER_PASSWORD, newId, startApp } from "../lib/harness"
import { PROVIDERS } from "../lib/providers"

/** The list the server was made with. Say which when it is not the whole one. */
const chosen = Object.keys(JSON.parse(readFileSync(process.env.AUTHISM_PROVIDERS ?? join(import.meta.dir, "../../data/providers.json"), "utf8")))
const left = Object.keys(PROVIDERS).find((name) => !chosen.includes(name)) ?? "nobody"

const app = await startApp()

test("only the chosen providers are there", async () => {
  const { browser } = await app.member()
  const { providers } = (await browser.get("/auth/methods")).body
  expect(providers).toEqual(chosen.map((id) => ({ id, name: PROVIDERS[id]!.name })))
  for (const name of chosen) {
    const visitor = app.browser()
    await app.through(visitor, name, { id: newId(), email: null })
    expect([name, (await visitor.user())?.providers]).toEqual([name, [name]])
  }
  for (const answer of [await browser.leave(left), await browser.leave(left, { link: true }), await browser.visit(`/auth/sign-in/${left}/callback?code=x&state=y`)])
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
