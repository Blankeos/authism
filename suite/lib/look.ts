// The first look at an app, before any test. Prints one line of JSON.
import { member } from "./anyone"
import { AUTHISM, Stop, config, has, translate } from "./config"
import { newEmail, newId, now, open } from "./harness"
import { ALL, providerSettings } from "./providers"

const say = (what: object) => new Promise<void>((done) => process.stdout.write(`authism:${JSON.stringify(what)}\n`, () => done()))

/** Every key at once, to see which providers the app knows. */
const { AUTH_TEST_PROVIDERS, ...keys } = providerSettings("", ALL)

try {
  const app = await open(AUTHISM ? keys : {})
  try {
    if (AUTHISM) {
      // Someone we put into the database ourselves: if the app doesn't know them, it reads another one.
      if (config.start || process.env.DATABASE_URL) {
        const [id, token, email] = [newId(), Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"), newEmail("planted")]
        const [user, session] = [`u${id}`, `s${id}`]
        await app.db`INSERT INTO auth_user (id, email, created_at, updated_at) VALUES (${user}, ${email}, ${now()}, ${now()})`
        await app.db`INSERT INTO auth_session (id, token_hash, user_id, created_at, last_used_at, expires_at) VALUES (${session}, ${new Bun.CryptoHasher("sha256").update(token).digest("hex")}, ${user}, ${now()}, ${now()}, ${now() + 600})`
        const browser = app.browser()
        browser.token = token
        const known = await browser.user()
        await app.db`DELETE FROM auth_user WHERE id = ${user}`
        if (known?.id !== user) throw new Stop("The app uses another database than the one in DATABASE_URL, so nothing was tested. It must read that setting, and what is set must win over its .env.")
      }
      // Better one clear word now than a hundred failures that look like holes.
      for (const route of ["/sign-up", "/sign-in", "/sign-out", "/reset-password", "/password", "/email"]) {
        if (!has(route)) continue
        const { status, body } = await app.browser().post(`/auth${route}`, {})
        if (status === 404 && body?.error?.code !== "method_off") {
          const { method, path } = translate("POST", `/auth${route}`)
          throw new Stop(`This is Authism, but ${method} ${path} answers 404. Is "${route}" somewhere else? Say where in authism.json: "routes": { "${route}": "/…" }. Doesn't the app have it? Then: false`)
        }
      }
      await say({ providers: (await app.browser().get("/auth/methods")).body.providers.map((one: { id: string }) => one.id) })
    } else {
      if (config.start && !config.throwaway && !(await app.usesOurs()))
        throw new Stop(`Can't tell which database the app uses, so nothing was tested. Point it at a throwaway one in "start": as a file in $THROWAWAY, or $DATABASE_URL. For example: "DB_FILE=$THROWAWAY/app.db bun server.ts"\nDoes it keep everything in memory, or is its database one that may be lost? Then say so: "throwaway": true`)
      await member(app)
      await say({ cookie: config.cookie })
    }
  } finally {
    if (config.start) await app.stop()
  }
} catch (error) {
  await say({ stop: error instanceof Stop ? error.message : `The first look went wrong: ${(error as Error).message}` })
}
process.exit()
