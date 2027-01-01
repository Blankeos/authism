import { expect, test } from "../lib/check"
import { PASSWORD, newEmail, newId, now, onlyRunning, startApp, withOrganizations } from "../lib/harness"
import { ANY, ONE, PROVIDERS, TWO } from "../lib/providers"

const app = await startApp()
const SESSION_CHANGES: [string, string, unknown?][] = [
  ["POST", "/auth/sign-up", { email: "x@example.com" }],
  ["POST", "/auth/sign-up/finish", { token: "x", password: PASSWORD }],
  ["POST", "/auth/sign-out", {}],
  ["POST", "/auth/reset-password", { email: "x@example.com" }],
  ["POST", "/auth/reset-password/finish", { token: "x", password: PASSWORD }],
  ["POST", "/auth/link", { token: "x" }],
  ["POST", "/auth/password", { password: PASSWORD }],
  ["POST", "/auth/email", { email: "x@example.com" }],
  ["POST", "/auth/email/finish", { token: "x" }],
  ["POST", `/auth/providers/${TWO}`, {}],
  ["POST", `/auth/providers/${ONE}`, {}],
  ["POST", "/auth/token", {}],
  ["DELETE", "/auth/sessions"],
  ["DELETE", "/auth/sessions/x"],
  ["DELETE", `/auth/providers/${TWO}`],
  ["DELETE", "/auth/user"],
]

test("says what is on, and who is signed in", async () => {
  const browser = app.browser()
  const methods = await browser.get("/auth/methods")
  const { providers, ...rest } = methods.body
  expect(rest).toEqual({ confirm_email: true, mail: true, code: true, organizations: onlyRunning && withOrganizations })
  // In the order of the app's own list, which may be another one than ours.
  const inOrder = (list: { id: string }[]) => list.toSorted((a, b) => (a.id < b.id ? -1 : 1))
  expect(inOrder(providers)).toEqual(inOrder(Object.entries(PROVIDERS).map(([id, { name }]) => ({ id, name }))))
  const session = await browser.get("/auth")
  expect(session.body).toEqual({ user: null, session: null })
  expect(session.headers.get("cache-control")).toBe("no-store")
})

test("an unknown path and an unknown provider are not_found in the usual shape", async () => {
  const browser = app.browser()
  for (const answer of [await browser.get("/auth/nothing"), await browser.click("/auth/sign-in/myspace"), await browser.post("/auth/providers/myspace")]) {
    expect(answer.status).toBe(404)
    expect(answer.body.error.code).toBe("not_found")
    expect(typeof answer.body.error.message).toBe("string")
  }
})

test("another site cannot act for someone who is signed in", async () => {
  const { browser, email } = await app.member()
  const { token } = browser
  const others: Record<string, string | undefined>[] = [
    { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    { origin: "https://evil.example", "sec-fetch-site": undefined },
    { origin: "null", "sec-fetch-site": undefined },
    { origin: `${app.origin}.evil.example`, "sec-fetch-site": undefined },
    { origin: app.origin.replace("http:", "https:"), "sec-fetch-site": undefined },
    { origin: undefined, "sec-fetch-site": "cross-site" },
    { origin: undefined, "sec-fetch-site": "same-site" },
  ]
  for (const headers of others) {
    for (const [method, path, json] of [...SESSION_CHANGES, ["POST", "/auth/sign-in", { email, password: PASSWORD }] as const]) {
      const answer = await browser.send(method, path, json === undefined ? { headers } : { json, headers })
      expect([path, answer.status, answer.body?.error?.code]).toEqual([path, 403, "cross_site"])
      expect(answer.cookies).toEqual([])
    }
  }
  expect(browser.token).toBe(token!)
  expect((await browser.user()).email).toBe(email)
})

test("a program that sends neither header is let through, and no other site may read answers", async () => {
  const { email } = await app.member()
  const answer = await app.browser().send("POST", "/auth/sign-in", {
    json: { email, password: PASSWORD }, headers: { origin: undefined, "sec-fetch-site": undefined },
  })
  expect(answer.status).toBe(200)
  const read = await app.browser().send("GET", "/auth", { headers: { origin: "https://evil.example" } })
  expect(read.headers.get("access-control-allow-origin")).toBeNull()
})

test("only JSON is read", async () => {
  const { email } = await app.member()
  const body = JSON.stringify({ email, password: PASSWORD })
  for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", undefined]) {
    const answer = await app.browser().send("POST", "/auth/sign-in", { body, headers: { "content-type": type } })
    expect([type, answer.status, answer.body.error.code]).toEqual([type, 415, "not_json"])
  }
  const fine = await app.browser().send("POST", "/auth/sign-in", { body, headers: { "content-type": "Application/JSON; charset=utf-8" } })
  expect(fine.status).toBe(200)
})

test("the same goes where no field is asked for", async () => {
  const { browser } = await app.member()
  const json = { "content-type": "application/json" }
  for (const [method, path] of [["POST", "/auth/sign-out"], ["DELETE", "/auth/user"]] as const) {
    expect((await browser.send(method, path, { body: "{}", headers: { "content-type": "text/plain" } })).status).toBe(415)
    expect((await browser.send(method, path, { body: "{", headers: json })).status).toBe(400)
    expect((await browser.send(method, path, { body: `{"x":"${"x".repeat(20_000)}"}`, headers: json })).status).toBe(413)
  }
  expect(await browser.user()).not.toBeNull()
})

test("a body over 16 KiB is refused, also when it does not say its size", async () => {
  const big = JSON.stringify({ email: "a@example.com", password: "x".repeat(20_000) })
  const headers = { "content-type": "application/json" }
  const told = await app.browser().send("POST", "/auth/sign-in", { body: big, headers })
  expect([told.status, told.body.error.code]).toEqual([413, "too_large"])
  const pieces = new ReadableStream({
    async start(out) {
      for (let i = 0; i < big.length; i += 5000) {
        out.enqueue(new TextEncoder().encode(big.slice(i, i + 5000)))
        await Bun.sleep(5)
      }
      out.close()
    },
  })
  const streamed = await app.browser().send("POST", "/auth/sign-in", { body: pieces, headers })
  expect(streamed.status).toBe(413)
})

test("odd bodies are refused, never a crash", async () => {
  const headers = { "content-type": "application/json" }
  const browser = app.browser()
  for (const body of ["", "{", "[]", "null", "7", '"x"', "[".repeat(8000), '{"email":1,"password":"x"}', '{"email":"a@example.com"}', '{"email":null,"password":null}', '{"email":["a@example.com"],"password":{}}', '{"email":"a\\u0000@example.com","password":"x"}', "\xff\xfe"]) {
    const answer = await browser.send("POST", "/auth/sign-in", { body, headers })
    expect([body.slice(0, 40), answer.status, answer.body.error.code]).toEqual([body.slice(0, 40), 400, "invalid_request"])
  }
  const nul = await browser.post("/auth/sign-up/finish", { token: "x", password: `${PASSWORD}\u0000` })
  expect(nul.body.error.code).toBe("invalid_request")
})

test("a field nobody asked for may hold anything, and half an emoji is no crash", async () => {
  const { email } = await app.member()
  const headers = { "content-type": "application/json" }
  const fine = await app.browser().send("POST", "/auth/sign-in", { body: JSON.stringify({ email, password: PASSWORD, more: "\0" }), headers })
  expect(fine.status).toBe(200)
  const { token } = await app.link(app.browser(), "/auth/sign-up", newEmail())
  expect([200, 400]).toContain((await app.browser().post("/auth/sign-up/finish", { token, password: PASSWORD, name: "Ana \ud83d" })).status)
})

test("when several things are wrong, everyone hears the same one", async () => {
  const [stranger, { browser }] = [app.browser(), await app.member()]
  if (ANY in PROVIDERS) await app.through(browser, ANY, { id: newId(), email: newEmail() })
  const of = async (who: typeof browser, path: string, json: object) => (await who.post(path, json)).body.error.code
  await app.db`INSERT INTO auth_limit (key, count, resets_at) VALUES (${`start_address:${stranger.address}`}, 60, ${now() + 600})`
  if (ANY in PROVIDERS) {
    expect(await of(stranger, `/auth/providers/${ANY}`, {})).toBe("signed_out")
    expect(await of(stranger, `/auth/providers/${ANY}`, { redirect_url: 1 })).toBe("invalid_request")
  }
  expect(await of(stranger, "/auth/email", { email: "ana" })).toBe("signed_out")
  expect(await of(stranger, "/auth/sign-up/finish", { token: "x", password: "x" })).toBe("invalid_token")
  if (ANY in PROVIDERS) expect(await of(browser, "/auth/password", { password: "x" })).toBe("confirm_email")
})

test("odd cookies and paths are refused, never a crash", async () => {
  for (const cookie of ["auth_session=", "auth_session=%00", "auth_session=' OR 1=1 --", `auth_session=${"a".repeat(4000)}`, "=;;=", "auth_session=é"]) {
    const answer = await app.browser().send("GET", "/auth", { headers: { cookie } })
    expect([cookie.slice(0, 30), answer.status, answer.body?.user]).toEqual([cookie.slice(0, 30), 200, null])
  }
  const { browser } = await app.member()
  for (const id of ["%00", "%ff", "'", "..%2f..", "a".repeat(3000)])
    expect([404, 400]).toContain((await browser.delete(`/auth/sessions/${id}`)).status)
  // It can't be anyone's, so nobody has to sign in to hear that.
  expect((await app.browser().delete("/auth/sessions/no.such.id")).body.error.code).toBe("not_found")
})

test("what needs a session says signed_out without one", async () => {
  const browser = app.browser()
  const { token } = await app.link(browser, "/auth/sign-up", newEmail())
  for (const [method, path, json] of [
    ["GET", "/auth/sessions"], ["DELETE", "/auth/sessions"], ["DELETE", "/auth/sessions/x"],
    ["POST", "/auth/password", { password: PASSWORD }], ["POST", "/auth/email", { email: newEmail() }],
    ["POST", "/auth/email/finish", { token }], ["DELETE", "/auth/user"], ["POST", "/auth/token", {}], ["DELETE", "/auth/providers/nobody"],
    ...(ANY in PROVIDERS ? [["DELETE", `/auth/providers/${ANY}`], ["POST", `/auth/providers/${ANY}`, {}]] : []),
  ] as [string, string, unknown?][]) {
    const answer = await browser.send(method, path, json === undefined ? {} : { json })
    expect([path, answer.status, answer.body.error.code]).toEqual([path, 401, "signed_out"])
  }
  expect((await browser.post("/auth/sign-out")).status).toBe(200)
})
