import { expect, test } from "bun:test"
import { shortenBody, shortenCookie, shortenText } from "./shorten"

test("nothing that opens anything reaches the panel whole", () => {
  const secret = "kZ3v".padEnd(43, "Q-_7")
  const jwt = `${secret}.${secret}.${secret}`
  const seen = JSON.stringify([
    shortenBody(JSON.stringify({ token: secret, password: "a quiet river at dawn", deep: [{ note: `see ${secret}` }] })),
    shortenBody(JSON.stringify({ token: jwt, url: `https://x.example/authorize?state=${secret}&nonce=${secret}&code_challenge=${secret}` })),
    shortenText(`/auth/sign-in/google/callback?code=ab12cd34&state=${secret}`),
    shortenText(`https://x.example/sign-up/finish#token=${secret}`),
    shortenCookie(`auth_session=${secret}; Path=/; HttpOnly`),
    shortenBody(`not json ${secret}`),
    shortenBody(JSON.stringify({ code: "8642 9753" })),
  ])
  expect(seen).not.toContain(secret.slice(0, 8))
  expect(seen).not.toContain("river")
  expect(seen).not.toContain("ab12cd34")
  expect(seen).not.toContain("9753")
  expect(seen).toContain("kZ3v…")
})
