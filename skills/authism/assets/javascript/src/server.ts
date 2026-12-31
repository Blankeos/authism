// A small app around the auth: its pages, one endpoint of its own, and /auth.
import { Hono } from "hono"
import { readdirSync } from "node:fs"
import { type Env, answerError, auth, finish, needUser, sameSiteOnly } from "./auth"

const app = new Hono<Env>()
app.onError(answerError)
app.route("/auth", auth)

// Your own endpoints use the same two checks.
app.use("/api/*", sameSiteOnly)
app.get("/api/hello", async (c) => {
  const { user } = await needUser(c)
  return c.json({ hello: user.email })
})

// The pages are plain files. Whatever isn't one of them is a page's address, and app.js knows which.
const folder = Bun.fileURLToPath(new URL("../../demo/site", import.meta.url))
const files = new Set(readdirSync(folder).map((name) => `/${name}`))
app.get("*", (c) => {
  const file = Bun.file(folder + (files.has(c.req.path) ? c.req.path : "/index.html"))
  return new Response(file, {
    headers: {
      "Content-Type": file.type,
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  })
})

const server = Bun.serve({
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 3000),
  idleTimeout: 30, // Coming back from a provider may take 25 seconds.
  fetch: (req, server) => app.fetch(req, { address: server.requestIP(req)?.address }),
})
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, async () => {
    // The requests that are here, then their mails. A second signal ends it at once.
    await Promise.race([server.stop(), Bun.sleep(10_000)])
    await finish()
    process.exit()
  })
console.log(`Listening on ${server.url}`)
