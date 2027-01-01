// Signing up, in and out in any app, judged by what it gives you and never by how it says so.
import { AUTHISM, NotChecked, Stop, config, has, translate, wants } from "./config"
import { type Answer, App, type Browser, OTHER_PASSWORD, PASSWORD, newEmail } from "./harness"
import { type Mail, linkIn } from "./mail"

const asked = ({ status, text }: Answer) => `${status} ${text.replace(/\s+/g, " ").slice(0, 300)}`
/** Too many of our own requests, in an app that can't tell our browsers apart. */
const tooMany = (answer: Answer, what: string) => {
  if (answer.status === 429 && !AUTHISM) throw new NotChecked(`the app's own limits stopped the test: ${what} answered 429`)
}
const named = (route: string) => {
  const { method, path } = translate(route === "/" ? "GET" : "POST", route === "/" ? "/auth" : `/auth${route}`)
  return `${method} ${path}`
}

/** Who the app says this browser is: an email, "someone" when it names none, or null. */
export async function who(app: App, browser: Browser, emails: string[] = []): Promise<string | null> {
  // Nobody first: a clock that moved on before the answer has then moved for the third one too.
  const [nobody, answer] = [await app.browser().get("/auth"), await browser.get("/auth")]
  if (answer.status === 429 && !AUTHISM) throw new NotChecked(`the app's limit on all requests together stopped the test: ${named("/")} answered 429 too`)
  if (answer.status >= 300 || !answer.text || answer.text === nobody.text) return null
  const name = emails.find((email) => answer.text.toLowerCase().includes(email.toLowerCase())) ?? [...answer.text.matchAll(/[\w.+-]+@example\.com/g)].map(([email]) => email).find((email) => !nobody.text.includes(email))
  // What it says to nobody may hold something new each time, such as the time.
  return name ?? (alike(answer.text, nobody.text, (await app.browser().get("/auth")).text) ? null : "someone")
}

/** The same as `alike`, for answers that are asked for only when it matters: by then a clock has moved on. */
export async function alikeLater(one: string, two: string, again: () => Promise<string>) {
  if (one === two) return true
  await Bun.sleep(1100)
  return alike(one, two, await again())
}

/** Whether two answers say the same, but for what also changes between the second one and a third of its kind: a time, a number of its own. */
export function alike(one: string, two: string, again: string) {
  const [a, b, c] = [one, two, again].map((text) => text.split(/[\s"'<>,:;{}()[\]]+/)) as [string[], string[], string[]]
  return a.length === b.length && b.length === c.length && a.every((part, i) => part === b[i] || b[i] !== c[i])
}

/** What names the person in what the app says about them. */
export const ids = async (browser: Browser) =>
  [...(await browser.get("/auth")).text.matchAll(/"(?:id|user_?id|_id|uid|uuid|nr|number|sub|username)":\s*("?)([^",}]+)\1/gi)].map(([, , value]) => value!)

/** The values that differ in what the app says about two people: each one's id, whatever it is called. */
export async function apart(one: Browser, two: Browser) {
  const pairs: [string, string][] = []
  const look = (a: unknown, b: unknown) => {
    if (typeof a === "object" && typeof b === "object" && a && b) for (const key of Object.keys(a)) look((a as any)[key], (b as any)[key])
    else if (["string", "number"].includes(typeof a) && a !== b && a !== "" && b !== undefined && b !== null) pairs.push([String(a), String(b)])
  }
  look((await one.get("/auth")).body, (await two.get("/auth")).body)
  return pairs
}

/** Whether two browsers are signed in to the same account. */
export async function same(app: App, one: Browser, two: Browser) {
  const [a, b] = [await who(app, one), await who(app, two)]
  if (!a || !b) return false
  const [mine, theirs] = [await ids(one), await ids(two)]
  return mine.length && theirs.length ? mine.some((id) => theirs.includes(id)) : a === b
}

export async function signIn(app: App, email: string, password = PASSWORD, browser = app.browser()) {
  const answer = await browser.signIn(email, password)
  return { browser, answer, is: await who(app, browser, [email]) }
}

/** Before a second mail is asked for, the first one must have come to the pretend server. */
export async function firstMail(app: App, email: string) {
  for (const route of ["", "/reset-password", "/sign-in/code"]) {
    if (app.mail.mails.length) return
    if (route && !has(route)) continue
    // One about signing up may have come while we looked.
    const answer = route ? await app.browser().post(`/auth${route}`, { email }) : undefined
    if (!answer || answer.status >= 300) continue
    if (await waitFor(app, email, 0, () => true, 10_000)) return
    throw new Stop(`${named(route)} answered ${answer.status}, and no mail came to the pretend mail server within 10 seconds. It may have gone to a real one, for ${email}, which is nobody's. So nothing more was sent. Let the app send to SMTP_HOST and SMTP_PORT, or to $MAIL_SERVICE instead of its mail service's address. Or leave mail out: "routes": { "${route}": false }${app.without()}`)
  }
}

const waitFor = (app: App, email: string, since: number, which: (mail: Mail) => boolean, ms = 2500) => new Promise<Mail | undefined>((done) => {
  const end = Date.now() + ms
  const look = () => {
    const mail = app.mail.mails.slice(since).findLast((one) => one.to === email.toLowerCase() && which(one))
    if (mail || Date.now() > end) done(mail)
    else setTimeout(look, 20)
  }
  look()
})

/** Whether the app writes to whoever signs up, once we know, and what the links in those mails open. */
let greets: boolean | undefined
const greetings = new Set<string>()
/** What a link opens, without what is new each time. */
const opens = ({ page, token }: { page: string; token: string }) => {
  const url = new URL(page)
  const words = [url.searchParams, new URLSearchParams(url.hash.slice(1))].flatMap((all) => [...all].map(([name, value]) => `${name}=${/^[a-z_-]{1,20}$/i.test(value) ? value : ""}`))
  return [url.pathname.replace(token, ""), ...words].join(" ")
}

/** Waits until the mail about signing up is in, so that nobody takes it for a later one. */
export async function settled(app: App, email: string) {
  if (AUTHISM || greets === false) return
  const mail = await waitFor(app, email, 0, () => true, greets ? 5000 : 1500)
  greets ??= Boolean(mail)
  const link = mail && linkIn(mail)
  if (link) greetings.add(opens(link))
}

/** The mail with the reset link. One about signing up may come late: what its link opens tells them apart. */
export async function resetMail(app: App, email: string, since: number, ms = 8000) {
  const like = (mail: Mail) => {
    const link = linkIn(mail)
    if (!link) return 0
    const what = opens(link)
    if (greetings.has(what)) return 1
    return /reset|forg[eo]t|recover|lost|pass/i.test(what) ? 3 : /verif|confirm|activat|welcome|sign-?up/i.test(what) ? 1 : 2
  }
  const sure = await waitFor(app, email, since, (mail) => like(mail) > (greets ? 1 : 2), 1000)
  if (sure) return sure
  const maybe = await waitFor(app, email, since, (mail) => like(mail) > 1, ms - 1000)
  // The one about signing up was in before, so this is another one, whatever it opens.
  return maybe ?? (greets ? waitFor(app, email, since, (mail) => like(mail) > 0, 0) : undefined)
}

/** Whether someone can be in without a mail, once we know. */
let needsMail: boolean | undefined
/** Tries to sign up, through the mail if the app wants that. `is` is null when it didn't work. */
export async function trySignUp(app: App, email = newEmail(), password = PASSWORD, browser = app.browser()) {
  const since = app.mail.mails.length
  const twoSteps = AUTHISM || has("/sign-up/finish")
  const fields = { email, ...(!twoSteps || wants("password", "/sign-up") || !AUTHISM ? { password } : {}), ...(wants("name", "/sign-up") && { name: "Ana Cole" }) }
  const answer = await browser.post("/auth/sign-up", AUTHISM ? { email } : fields)
  let last = answer
  let is = AUTHISM ? null : await who(app, browser, [email])
  if (!is && answer.status < 400) {
    // Waits long for the first one, as a busy machine is slow. An app that did without a mail before gets less.
    const mail = await waitFor(app, email, since, (one) => AUTHISM || linkIn(one) !== null, needsMail === false ? 600 : 5000)
    const link = mail && linkIn(mail)
    if (link && twoSteps) last = await browser.post("/auth/sign-up/finish", { token: link.token, password, ...(wants("name", "/sign-up/finish") && { name: "Ana Cole" }) })
    else if (link) last = await browser.visit(link.page)
    is = await who(app, browser, [email])
    if (!is && !AUTHISM) ({ is, answer: last } = await signIn(app, email, password, browser))
    if (is) needsMail ??= Boolean(link)
  }
  return { email, password, browser, is, answer, last }
}

let knowsCookie = AUTHISM || config.cookie !== undefined
/** Someone with an account, signed in. */
export async function member(app: App, email = newEmail()) {
  const one = await trySignUp(app, email)
  tooMany(one.answer, named("/sign-up"))
  tooMany(one.last, named("/sign-in"))
  if (!one.is) throw new Stop(`Could not sign up. ${named("/sign-up")} answered ${asked(one.answer)}${one.last === one.answer ? "" : `\nand after that ${asked(one.last)}`}\nIs it another route, or do its fields have other names? Set "routes" or "fields".`)
  if (!knowsCookie) await findCookie(app, one.browser)
  return one
}

/** Which of its cookies is the session: the one that is enough alone. */
async function findCookie(app: App, browser: Browser) {
  const all = [...browser.jar]
  for (const [name, value] of all) {
    const alone = app.browser()
    alone.jar.set(name, value)
    if (await who(app, alone)) {
      config.cookie = name
      knowsCookie = true
      return
    }
  }
  throw new Stop(all.length ? `None of its cookies (${all.map(([name]) => name).join(", ")}) is a session by itself.` : "Signing up gave no cookie. An app that hands its token to the page isn't covered.")
}

/** Asks for a mail and reads the link in it. */
export async function resetLink(app: App, email: string, browser = app.browser()) {
  await settled(app, email)
  const since = app.mail.mails.length
  const answer = await browser.post("/auth/reset-password", { email })
  tooMany(answer, named("/reset-password"))
  const mail = await resetMail(app, email, since)
  if (!mail) throw new NotChecked(app.mail.mails.length > since || answer.status >= 400
    ? `${named("/reset-password")} answered ${asked(answer)}, and no reset link came`
    : `no mail came from ${named("/reset-password")}. Does the app send to the pretend mail server?`)
  return { answer, mail, ...linkIn(mail)! }
}

export const reset = (browser: Browser, token: string, password = OTHER_PASSWORD) => browser.post("/auth/reset-password/finish", { token, password })

export { asked, named, tooMany, waitFor }
