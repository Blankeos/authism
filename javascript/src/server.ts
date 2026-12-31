// A small app around the auth: its pages, one endpoint of its own, and /auth.
import { Hono } from "hono"
import { type Env, answerError, auth, needUser, sameSiteOnly } from "./auth"

const app = new Hono<Env>()
app.onError(answerError)
app.route("/auth", auth)

// Your own endpoints use the same two checks.
app.use("/api/*", sameSiteOnly)
app.get("/api/hello", async (c) => {
  const { user } = await needUser(c)
  return c.json({ hello: user.email })
})

const page = Bun.file(new URL("../../example/index.html", import.meta.url))
app.get("*", (c) =>
  c.body(page.stream(), 200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  }),
)

const server = Bun.serve({
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 3000),
  fetch: (req, server) => app.fetch(req, { address: server.requestIP(req)?.address }),
})
console.log(`Listening on ${server.url}`)
