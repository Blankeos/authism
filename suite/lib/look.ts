// The first look at an app, before any test. Prints one line of JSON.
import { firstMail, member, waitFor } from "./anyone"
import { AUTHISM, Stop, config, has, translate } from "./config"
import { newEmail, open } from "./harness"
import { holds, prove, refuseNamed, refuseOpen, trace } from "./proof"
import { isOld, knows } from "./planted"
import { ALL, providerSettings } from "./providers"

const say = (what: object) => new Promise<void>((done) => process.stdout.write(`authism:${JSON.stringify(what)}\n`, () => done()))

/** Every key at once, to see which providers the app knows. */
const { AUTH_TEST_PROVIDERS, ...keys } = providerSettings("", ALL)

try {
  if (!AUTHISM) refuseNamed(config)
  const app = await open(AUTHISM ? keys : {})
  try {
    if (AUTHISM) {
      const known = !(config.start || process.env.DATABASE_URL) || (await knows(app, async (token) => {
        const browser = app.browser()
        browser.token = token
        return (await browser.user())?.id
      }).catch((error: Error) => error))
      // Its tables had other columns then.
      if (known !== true && isOld((await app.browser().get("/auth/methods")).body)) throw new Stop("This app was made before the recipe's versions had numbers. Its tables are others than these tests know, so they can't run, and it lacks security fixes. Bring it up to date first: https://authism.pages.dev/changes")
      if (known instanceof Error) throw known
      if (!known) throw new Stop("The app uses another database than the one in DATABASE_URL, so nothing was tested. It must read that setting, and what is set must win over its .env.")
      // Better one clear word now than a hundred failures that look like holes.
      for (const route of ["/sign-up", "/sign-in", "/sign-out", "/reset-password", "/password", "/email"]) {
        if (!has(route)) continue
        const { status, body } = await app.browser().post(`/auth${route}`, {})
        if (status === 404 && body?.error?.code !== "method_off") {
          const { method, path } = translate("POST", `/auth${route}`)
          throw new Stop(`This is Authism, but ${method} ${path} answers 404. Is "${route}" somewhere else? Say where in authism.json: "routes": { "${route}": "/…" }. Doesn't the app have it? Then: false`)
        }
      }
      const methods = (await app.browser().get("/auth/methods")).body
      // And one mail, before hundreds.
      if (methods.mail && methods.confirm_email && has("/sign-up")) {
        const email = newEmail("first")
        const { status } = await app.browser().post("/auth/sign-up", { email })
        if (status === 200 && !(await waitFor(app, email, 0, () => true, 10_000))) throw new Stop(`The app was asked for a mail to ${email}, which is nobody's, and none came to the pretend mail server within 10 seconds. It may have gone to a real one, so nothing more was sent. The app must send to SMTP_HOST and SMTP_PORT, as they are set when it starts.${app.without()}`)
      }
      await say({ providers: methods.providers.map((one: { id: string }) => one.id), old: isOld(methods) })
    } else {
      const email = newEmail("first")
      if (config.start && !config.throwaway) {
        refuseOpen(app.place)
        // One account, and not a second one before it is found.
        await member(app, email).catch(async (error: Error) => {
          if (await holds(app.place, email)) throw error
          throw new Stop(`${error.message}\n${await trace(app.place, email)}${app.without()}`)
        })
        await prove(app.place, email)
      } else await member(app, email)
      await firstMail(app, email)
      await say({ cookie: config.cookie })
    }
  } finally {
    if (config.start) await app.stop()
  }
} catch (error) {
  await say({ stop: error instanceof Stop ? error.message : `The first look went wrong: ${(error as Error).message}` })
}
process.exit()
