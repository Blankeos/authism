// What every sign-in must get right, however it is made. Authism runs these too: the other files check its exact promises.
// They judge what an attacker gets, so an app isn't blamed for other names, other words or other status codes.
import { alikeLater, apart, ids, member, named, reset, resetLink, resetMail, same, settled, signIn, tooMany, trySignUp, waitFor, who } from "../lib/anyone"
import { NotChecked, check as checkOne } from "../lib/check"
import { AUTHISM, config, has, wants } from "../lib/config"
import { type Answer, type Browser, OTHER_PASSWORD, PASSWORD, newEmail, newId, startApp, until } from "../lib/harness"
import { codeIn } from "../lib/mail"
import { PROVIDERS, called } from "../lib/providers"

const app = await startApp()

/** Others count all of us as one visitor, so each check gets an app that has seen nobody yet. */
const check = (page: string, name: string, stranger: string, look: string, work: () => Promise<void>) =>
  checkOne(name, { stranger, page, look }, async () => {
    if (!AUTHISM) await app.fresh()
    await work()
  })
const needs = (route: string) => { if (!has(route)) throw new NotChecked(`the app has no ${route} in "routes"`) }
/** Fails with this sentence, which is all that people read. */
const must = (right: unknown, otherwise: string) => { if (!right) throw new Error(otherwise) }
/** An answer without what is new each time. */
const shape = ({ status, text }: Answer, ...hide: string[]) => hide.reduce((all, one) => all.replaceAll(one, "…"), `${status} ${text.toLowerCase()}`)
/** An answer's words. Any number in it may be a time, or how many tries are left. */
const words = ({ status, text }: Answer) => `${status} ${text.toLowerCase().replace(/[^\s"'<>,:;{}()[\]]*\d[^\s"'<>,:;{}()[\]]*/g, "…")}`
/** NIST SP 800-63B allows no more wrong guesses in a row than this. */
const MOST = 100

check("/spec/passwords", "only the right password opens an account", "sign in to any account", "how sign-in compares the password and builds its query", async () => {
  const { email } = await member(app)
  const never = async (what: string, body: object) => {
    const browser = app.browser()
    const answer = await browser.post("/auth/sign-in", body)
    must(!(await who(app, browser)), `${named("/sign-in")} let someone in with ${what}`)
    return answer
  }
  tooMany(await never("a wrong password", { email, password: OTHER_PASSWORD }), named("/sign-in"))
  await never("an empty password", { email, password: "" })
  if (!config.form) await never("an object for a password", { email, password: { $ne: null } })
  await never("a database trick in the email", { email: `${email}' -- `, password: OTHER_PASSWORD })
  // A new app, as those four may be all it allows.
  if (!AUTHISM) await app.fresh()
  if (!AUTHISM) await member(app)
  await never("a database trick in the password", { email, password: "' OR '1'='1" })
  await never("a database trick in the email", { email: "' OR 1=1 -- ", password: "x" })
  if (!config.form) await never("an object for an email", { email: { $gt: "" }, password: { $gt: "" } })
})

check("/spec/endpoints#sign-in", "signing in never tells who has an account", "find out which addresses have an account", "the answers of sign-in: a wrong password and an unknown address must get the same one", async () => {
  const { email } = await member(app)
  const unknown = newEmail()
  const [wrong, nobody] = [await app.browser().signIn(email, OTHER_PASSWORD), await app.browser().signIn(unknown, OTHER_PASSWORD)]
  tooMany(nobody, named("/sign-in"))
  const same = await alikeLater(shape(wrong, email), shape(nobody, unknown), async () => shape(await app.browser().signIn(unknown, OTHER_PASSWORD), unknown))
  must(same, `A wrong password got "${shape(wrong, email)}", an unknown address "${shape(nobody, unknown)}"`)
})

check("/spec/passwords", "nor does the time it takes", "find out which addresses have an account, by the time sign-in takes", "sign-in for an unknown address: it must hash the password too, against a made-up hash", async () => {
  let { email } = await member(app)
  const ask = async (who: string) => {
    const browser = app.browser()
    const started = performance.now()
    const { status } = await browser.signIn(who, OTHER_PASSWORD)
    return status === 429 ? undefined : performance.now() - started
  }
  const even = async () => {
    const took: Record<"known" | "unknown", number[]> = { known: [], unknown: [] }
    // A busy machine only makes an answer slower, so the quicker ones tell most: each time the one that a quarter of them beat.
    const quick = (times: number[]) => times.toSorted((a, b) => a - b)[Math.floor(times.length / 4)]!
    const share = () => quick(took.unknown) / quick(took.known)
    // One to warm up, which doesn't count.
    await ask(newEmail())
    for (let pairs = 0, anew = 0; pairs < 20 || (pairs < 40 && share() > 0.4 && share() < 0.8); ) {
      // In turns, so that neither is always the first.
      const [first, second] = [await ask(pairs % 2 ? email : newEmail()), await ask(pairs % 2 ? newEmail() : email)]
      if (first === undefined || second === undefined) {
        if (AUTHISM || ++anew > 8) break
        await app.fresh()
        email = (await member(app)).email
        await ask(newEmail())
        continue
      }
      took.known.push(pairs % 2 ? first : second)
      took.unknown.push(pairs % 2 ? second : first)
      pairs++
    }
    if (took.known.length < 5) throw new NotChecked("the app's own limits came before there was enough to compare")
    // Without a made-up hash an unknown address answers many times faster.
    return share() > 0.6 || quick(took.known) - quick(took.unknown) < 3
  }
  // A busy machine can fool it once, so it measures again before it blames anyone.
  must((await even()) || (await even()), "An unknown address is answered much faster than a wrong password")
})

/** Guesses until it is refused. After how many, if ever, and how it says so. */
async function guess(email: string, times: number, browser: () => Browser) {
  const first = await browser().signIn(email, OTHER_PASSWORD)
  tooMany(first, named("/sign-in"))
  for (let i = 1; i < times; i++) {
    const answer = await browser().signIn(email, `${OTHER_PASSWORD} ${i}`)
    if (words(answer) !== words(first)) return { refusal: words(answer), stopped: i }
  }
  // Some keep answering the same, and only stop listening.
  const { is } = await signIn(app, email, PASSWORD, browser())
  return { refusal: undefined, stopped: is ? 0 : times }
}

/** Tries wrong ones, then the right one, which must be refused by then. */
async function guesses(what: string, begin: () => Promise<{ browser: Browser; wrong: (i: number) => Promise<Answer>; right: () => Promise<Answer>; opened: () => Promise<boolean> }>) {
  /** A limit on all requests together says nothing about guesses, and hides what the right one does. */
  const shut = async (answer: Answer, browser: Browser) => answer.status === 429 && (await browser.get("/auth")).status === 429
  let most = MOST
  for (;;) {
    const { browser, wrong, right, opened } = await begin()
    let tried = 0
    let all = false
    for (; tried < most; tried++) {
      const answer = await wrong(tried + 1)
      if (answer.status !== 429 && answer.status !== 423) continue
      all = await shut(answer, browser)
      break
    }
    if (!all && !tried) throw new NotChecked(`the app's own limits stopped the test before the first of the wrong ${what}`)
    if (!all) all = await shut(await right(), browser)
    if (!all) {
      const open = await opened()
      if (open && most < MOST) throw new NotChecked(`the app refuses every request after a while, not just ${what}, so only ${tried} wrong ones could be tried. The right one still worked after them`)
      return must(!open, `${tried} wrong ${what} were tried, and the right one still worked after them`)
    }
    // Once more in a new app, with fewer, so that the right one is still heard.
    if (most < MOST || tried < 8) throw new NotChecked(`the app refuses every request after a while, not just ${what}, before there were enough guesses to tell: ${named("/")} answered 429 too`)
    most = tried - 6
    await app.fresh()
  }
}

check("/spec/limits", "password guesses come to an end", "try passwords for as long as they like", "sign-in: count the wrong guesses for each account and each visitor, and refuse after a few", async () => {
  await guesses("passwords", async () => {
    const { email } = await member(app)
    const browser = app.browser()
    let is: string | null = null
    const right = async () => {
      const done = await signIn(app, email, PASSWORD, browser)
      is = done.is
      return done.answer
    }
    return { browser, wrong: (i) => browser.signIn(email, `${OTHER_PASSWORD} ${i}`), right, opened: async () => is !== null }
  })
})

check("/spec/limits", "guesses at the same moment are counted too", "try many passwords by sending them all at once", "sign-in: count the guess before the password is checked, in one step", async () => {
  // What it allows one after the other, to compare with.
  const { stopped, refusal } = await guess((await member(app)).email, MOST + 1, () => app.browser("203.0.113.14"))
  if (!AUTHISM) await app.fresh()
  // A busy machine can hide the gap once, so it gets a few tries.
  for (const address of ["203.0.113.10", "203.0.113.15", "203.0.113.16"]) {
    const { email } = await member(app)
    const visitor = () => app.browser(address)
    // macOS lets 128 wait at the door. One that is turned away there was not tried.
    const sent = await Promise.all(Array.from({ length: 120 }, (_, i) => visitor().signIn(email, `${OTHER_PASSWORD} ${i}`).catch(() => undefined)))
    const answers = sent.filter((one) => one !== undefined)
    const kinds = new Set(answers.map(words))
    const tried = answers.filter((answer) => ![408, 423, 429, 500, 502, 503, 504].includes(answer.status) && words(answer) !== refusal).length
    // A limit that never says so shows in whether the right password works. One that said so above would say so here.
    if (stopped > MOST && kinds.size === 1 && !(await signIn(app, email, PASSWORD, visitor())).is) return
    must(tried <= MOST, `Of 120 passwords sent at once, more than ${MOST} were tried`)
    must(!stopped || tried <= 1.5 * stopped + 5, "Sent at once, many more passwords were tried than one after the other")
    if (!AUTHISM) await app.fresh()
  }
})

check("/spec/limits", "an invented address brings no new guesses", "get new guesses by writing another X-Forwarded-For each time", "how the caller's address is found: take the last one your own proxy added, never the first", async () => {
  const { email } = await member(app)
  // As it arrives behind a proxy that adds the real address at the end.
  const real = "203.0.113.11"
  const { stopped } = await guess(email, MOST + 1, () => app.browser(real))
  if (!stopped) throw new NotChecked("there is no limit to get around")
  // Whether the right password works tells more than how a wrong one is answered, and takes only one request.
  const { is } = await signIn(app, email, PASSWORD, app.browser(`198.51.100.77, ${real}`))
  must(!is, "After the limit, a made-up first address in X-Forwarded-For was let in again")
})

check("/spec/sessions", "signing in always makes a new session", "plant a session in someone's browser, and share it once they sign in", "sign-in: always make a new session token, never keep the one the browser brought", async () => {
  const { email, browser } = await member(app)
  const first = browser.token!
  const planted = app.browser()
  planted.token = "p".repeat(43)
  await signIn(app, email, PASSWORD, planted)
  must(planted.token !== "p".repeat(43), "The browser's old cookie became the new session")
  // The same with a cookie that the app itself gave out, before anyone signed in.
  const visitor = app.browser()
  await visitor.get("/auth")
  const before = visitor.token
  const { is } = await signIn(app, email, PASSWORD, visitor)
  if (!is) throw new NotChecked("the app's own limits stopped the test")
  must(!before || visitor.token !== before, "The cookie from before the sign-in became the session")
  must(visitor.token !== first, "Two sign-ins got the same session")
})

check("/spec/sessions", "signing out ends the session itself, not just the cookie", "keep using a copied cookie after its owner signed out", "sign-out: delete the session on the server too", async () => {
  const { browser } = await member(app)
  const kept = browser.token!
  await browser.post("/auth/sign-out")
  const thief = app.browser()
  thief.token = kept
  must(!(await who(app, thief)), `After ${named("/sign-out")} the old cookie still opened the account`)
})

check("/spec/secrets", "a session can't be made up", "make a cookie that opens someone else's account", "how the session token is made: 128 random bits or more, or a signature that is checked", async () => {
  const [one, two] = [await member(app), await member(app)]
  const [a, b] = [one.browser.token!, two.browser.token!].map(decodeURIComponent) as [string, string]
  must(a.length >= 16 && b.length >= 16, `The session cookie is only ${a.length} characters long`)
  const opens = async (what: string, token: string) => {
    if (token === a || token === b) return
    const thief = app.browser()
    thief.token = encodeURIComponent(token) === token ? token : encodeURIComponent(token)
    must(!(await who(app, thief)), `A cookie made of ${what} opened an account`)
  }
  // Whatever sets one person apart from the other, changed in the token.
  const pairs = await apart(one.browser, two.browser)
  const swap = (text: string) => [...pairs, [one.email, two.email]].reduce((all, [mine, theirs]) => all.replaceAll(mine!, theirs!), text)
  await opens("the other one's id", swap(a))
  for (const id of [...pairs.map(([, theirs]) => theirs), two.email]) for (const how of ["base64", "base64url", "hex"] as const) await opens("someone's id or email", Buffer.from(id).toString(how))
  const decoded = Buffer.from(a, "base64").toString()
  await opens("the other one's id", Buffer.from(swap(decoded)).toString("base64"))
  // A signed token: does anyone look at the signature?
  const [head, body, signature] = a.split(".")
  if (head && body && signature !== undefined) {
    const claims = swap(Buffer.from(body, "base64url").toString())
    const part = (text: string) => Buffer.from(text).toString("base64url")
    await opens("changed contents and the old signature", `${head}.${part(claims)}.${signature}`)
    for (const alg of ["none", "None"]) await opens("changed contents and no signature", `${part(JSON.stringify({ alg, typ: "JWT" }))}.${part(claims)}.`)
  }
  // The next one along.
  const digits = /^(.*?)(\d{1,12})$/.exec(a)
  if (digits && digits[1] === /^(.*?)(\d{1,12})$/.exec(b)?.[1]) must(false, "Session tokens count up")
})

check("/spec/sessions", "no script or other site can use the cookie", "act as someone who only opened the stranger's page", "the session cookie: HttpOnly, and SameSite=Lax or Strict", async () => {
  const { email } = await member(app)
  const browser = app.browser()
  const { answer } = await signIn(app, email, PASSWORD, browser)
  const cookie = answer.cookies.find((one) => one.name === (config.cookie ?? "auth_session") && one.value)
  if (!cookie) throw new NotChecked("sign-in set no cookie")
  must("httponly" in cookie.attributes, "The session cookie is not HttpOnly: any script on a page can copy it")
  if (/^(lax|strict)$/i.test(cookie.attributes.samesite ?? "")) return
  // Without SameSite some browsers send it along from other sites. The app may still refuse them.
  await browser.send("POST", "/auth/sign-out", { body: "", headers: { "content-type": "text/plain", origin: "https://evil.example", "sec-fetch-site": "cross-site" } })
  must(await who(app, browser), "The session cookie has no SameSite, and a request from another site was obeyed")
})

check("/spec/requests", "another site signs nobody in", "sign someone in to the stranger's own account without them noticing, and see what they do there", "sign-in: refuse a request whose Origin is another site, or read nothing but application/json", async () => {
  const { email } = await member(app)
  for (const [type, body] of [
    ["application/x-www-form-urlencoded", new URLSearchParams({ email, password: PASSWORD }).toString()],
    ["text/plain", JSON.stringify({ email, password: PASSWORD })],
  ] as const) {
    const names = config.fields ?? {}
    const renamed = Object.entries(names).reduce((all, [ours, theirs]) => (typeof theirs === "string" ? all.replace(new RegExp(`(^|[&"])${ours}(?=[="])`), `$1${theirs}`) : all), body)
    const victim = app.browser()
    await victim.send("POST", "/auth/sign-in", { body: renamed, headers: { "content-type": type, origin: "https://evil.example", "sec-fetch-site": "cross-site" } })
    must(!(await who(app, victim)), `${named("/sign-in")} took a form from another site (${type})`)
  }
})

check("/spec/requests", "no other site may read the answers", "read someone's account from a page of their own", "the CORS headers: name your own sites, never repeat whatever Origin came in", async () => {
  const { browser } = await member(app)
  for (const origin of ["https://evil.example", "null"]) {
    const { headers } = await browser.send("GET", "/auth", { headers: { origin } })
    must(headers.get("access-control-allow-origin") !== origin || headers.get("access-control-allow-credentials") !== "true", `Answers may be read by ${origin}, with the visitor's cookies`)
  }
})

check("/spec/requests", "no answer holds a password or its hash", "read password hashes, and guess them at home", "what is sent back about a user: pick the fields, never the whole row", async () => {
  const { email, browser, answer } = await member(app)
  for (const { text } of [answer, await browser.get("/auth"), (await signIn(app, email)).answer]) {
    must(!text.includes(PASSWORD), "An answer repeats the password")
    must(!/\$(argon2|2[aby]|scrypt|pbkdf2)|password_?hash|hashed_?password|"password"\s*:\s*"/i.test(text), "An answer holds the password's hash")
  }
})

check("/spec/passwords", "a password of three letters is refused", "guess it in no time", "sign-up: ask for eight characters or more", async () => {
  const { is, answer } = await trySignUp(app, newEmail(), "abc")
  if (!is) tooMany(answer, named("/sign-up"))
  must(!is, `${named("/sign-up")} took the password "abc"`)
})

check("/spec/endpoints#sign-up", "signing up again with someone's address opens nothing", "take over an account by signing up with its address", "sign-up: an address that has an account must never get a new password or a session", async () => {
  const { email, browser } = await member(app)
  const again = await trySignUp(app, email, OTHER_PASSWORD)
  must(!(await same(app, again.browser, browser)), "Signing up again with the same address opened the account that was there")
  const owner = await signIn(app, email)
  tooMany(owner.answer, named("/sign-in"))
  must(owner.is, "Signing up again changed the password of the account that was there")
})

check("/spec/endpoints#reset", "a reset link works once, and puts everyone else out", "stay in an account after its owner took it back, or use an old link", "the end of a reset: use the link up, and delete all sessions of the account", async () => {
  needs("/reset-password")
  needs("/reset-password/finish")
  const { email, browser } = await member(app)
  const { token, answer, mail } = await resetLink(app, email)
  must(!answer.text.includes(token), `${named("/reset-password")} hands the link's token to whoever asked`)
  if (mail.to !== email) throw new Error("The link went to another address")
  const done = await reset(app.browser(), token)
  tooMany(done, named("/reset-password/finish"))
  const { is } = await signIn(app, email, OTHER_PASSWORD)
  if (!is) throw new NotChecked(`${named("/reset-password/finish")} answered ${done.status}, and the new password doesn't work. Do its fields have other names?`)
  must(!(await who(app, browser)), "Whoever was signed in before the reset still is")
  await reset(app.browser(), token, "a third password for it")
  must(!(await signIn(app, email, "a third password for it")).is, "The same link changed the password twice")
  must(!(await signIn(app, email, PASSWORD)).is, "The old password still works")
})

check("/spec/secrets", "a reset link can't be guessed", "guess the token of a reset and take the account", "how the token is made: 128 random bits or more", async () => {
  needs("/reset-password")
  needs("/reset-password/finish")
  const { email } = await member(app)
  const { token } = await resetLink(app, email)
  if (token.length >= 16 && !/^\d+$/.test(token)) return must(!token.toLowerCase().includes(Buffer.from(email).toString("hex")) && !Buffer.from(token, "base64").toString().startsWith(email), "The token is made from the email")
  // A short code is fine when there are only a few tries.
  await guesses("reset codes", async () => {
    const { email } = await member(app)
    const { token } = await resetLink(app, email)
    const browser = app.browser()
    return { browser, wrong: (i) => reset(browser, String((Number(token.replace(/\D/g, "0")) + i) % 10 ** token.length).padStart(token.length, "0")), right: () => reset(browser, token), opened: async () => Boolean((await signIn(app, email, OTHER_PASSWORD)).is) }
  })
})

check("/spec/endpoints#reset", "asking for a reset tells nobody who has an account", "find out which addresses have an account", "the start of a reset: the same answer for everyone, without waiting for the mail", async () => {
  needs("/reset-password")
  const { email } = await member(app)
  const unknown = newEmail()
  // Whoever waits for the mail to go is noticed.
  app.mail.delay = 1500
  const ask = async (who: string) => {
    const started = performance.now()
    const answer = await app.browser().post("/auth/reset-password", { email: who })
    tooMany(answer, named("/reset-password"))
    return { answer, took: performance.now() - started }
  }
  try {
    const [nobody, known] = [await ask(unknown), await ask(email)]
    const same = await alikeLater(shape(known.answer, email), shape(nobody.answer, unknown), async () => shape((await ask(unknown)).answer, unknown))
    must(same, `An address with an account got "${shape(known.answer, email)}", one without "${shape(nobody.answer, unknown)}"`)
    // A busy machine may hold one of them up, but hardly twice.
    must(known.took - nobody.took < 1000 || (await ask(email)).took - (await ask(unknown)).took < 1000, "Only an address with an account waits until its mail is sent")
  } finally {
    app.mail.delay = 0
  }
})

check("/spec/mail", "the link in the mail never comes from the request", "send someone a real mail whose link leads to the stranger's site, with the token in it", "the start of a link: use the address from your settings, never the Host header", async () => {
  needs("/reset-password")
  const { email } = await member(app)
  await settled(app, email)
  const since = app.mail.mails.length
  const evil = "evil.example"
  for (const headers of [{ host: evil, "x-forwarded-host": evil, "x-forwarded-proto": "https", forwarded: `host=${evil}` }, { "x-forwarded-host": evil }, { origin: `https://${evil}` }]) {
    // Turning such a request away is as good.
    await app.browser().send("POST", "/auth/reset-password", { json: { email }, headers })
  }
  const came = await resetMail(app, email, since, 2500)
  // One for each of the three, unless the app turned some away.
  const all = () => app.mail.mails.slice(since).filter((mail) => mail.to === email).length >= 3
  if (came) await until(all, 1000)
  const mails = app.mail.mails.slice(since).filter((mail) => mail.to === email)
  must(!mails.some((mail) => mail.raw.includes(evil)), "The link in the mail leads to the site named in the request")
  if (!came) await resetLink(app, email)
})

check("/spec/endpoints#change-the-password-or-email", "a new password puts the other browsers out", "stay in an account after its owner changed the password", "the change of a password: delete the account's other sessions", async () => {
  needs("/password")
  const { email, browser } = await member(app)
  const thief = await signIn(app, email)
  const answer = await browser.post("/auth/password", { password: OTHER_PASSWORD, ...(wants("current_password", "/password") && { current_password: PASSWORD }) })
  if (!(await signIn(app, email, OTHER_PASSWORD)).is) throw new NotChecked(`${named("/password")} answered ${answer.status}, and the new password doesn't work. Do its fields have other names?`)
  must(!(await signIn(app, email, PASSWORD)).is, "The old password still works")
  must(!(await who(app, thief.browser)), "Another browser is still signed in after the password changed")
})

/** Asks for a code and reads it in the mail. */
async function codeFor(browser: Browser, email: string) {
  await settled(app, email)
  const since = app.mail.mails.length
  const answer = await browser.post("/auth/sign-in/code", { email })
  tooMany(answer, named("/sign-in/code"))
  const mail = await waitFor(app, email, since, (one) => codeIn(one) !== null, 8000)
  if (!mail) throw new NotChecked(`no code came by mail from ${named("/sign-in/code")}, which answered ${answer.status}`)
  must(!answer.text.includes(codeIn(mail)!), `${named("/sign-in/code")} hands the code to whoever asked`)
  return codeIn(mail)!
}
const finish = (browser: Browser, email: string, code: string) => browser.post("/auth/sign-in/code/finish", { code, ...(wants("email", "/sign-in/code/finish") && { email }) })

check("/spec/codes#finishing", "a mailed code works once", "use a code that was used before", "the end of a sign-in with a code: use the code up", async () => {
  needs("/sign-in/code")
  needs("/sign-in/code/finish")
  const { email } = await member(app)
  const browser = app.browser()
  const code = await codeFor(browser, email)
  const cookies = new Map(browser.jar)
  const answer = await finish(browser, email, code)
  if (!(await who(app, browser))) throw new NotChecked(`${named("/sign-in/code/finish")} answered ${answer.status}, and nobody is signed in. Does it want the email too? Set "email" for it in "fields".`)
  const again = app.browser()
  again.jar = cookies
  await finish(again, email, code)
  must(!(await who(app, again)), "The same code signed in twice")
})

/** Signs up with someone else's address, so without ever seeing its mail. Whether that opens an account already. */
async function squat() {
  const [email, since, squatter] = [newEmail(), app.mail.mails.length, app.browser()]
  await squatter.post("/auth/sign-up", AUTHISM ? { email } : { email, password: PASSWORD, ...(wants("name", "/sign-up") && { name: "Jo Park" }) })
  await settled(app, email)
  const early = (await who(app, squatter)) ?? (await signIn(app, email, PASSWORD, squatter)).is
  return { email, squatter, inside: Boolean(early) || app.mail.mails.length === since }
}

check("/spec/codes#whose-account-it-opens", "a mailed code: whoever took an address first is out once its owner comes", "sign up with someone's address before them, and share the account later", "the end of a sign-in with a code: before it opens an account whose email nobody confirmed, take out its password and sessions", async () => {
  needs("/sign-in/code")
  needs("/sign-in/code/finish")
  const { email, squatter, inside } = await squat()
  if (!inside) return
  const owner = app.browser()
  await finish(owner, email, await codeFor(owner, email))
  if (!(await who(app, owner))) return
  must(!(await who(app, squatter)), "The one who signed up with the address first is still in the account")
  must(!(await signIn(app, email)).is, "The password of the one who signed up first still opens the account")
})

check("/spec/codes#finishing", "guesses at a code come to an end", "try codes until one opens the account", "the end of a sign-in with a code: a few wrong tries end the code", async () => {
  needs("/sign-in/code")
  needs("/sign-in/code/finish")
  await guesses("codes", async () => {
    const { email } = await member(app)
    const browser = app.browser()
    const code = await codeFor(browser, email)
    return { browser, wrong: (i) => finish(browser, email, String((Number(code) + i) % 10 ** code.length).padStart(code.length, "0")), right: () => finish(browser, email, code), opened: async () => Boolean(await who(app, browser)) }
  })
})

if (!Object.keys(PROVIDERS).length) check("/spec/providers", "nobody gets in through a provider the wrong way", "-", "-", async () => { throw new NotChecked("the app has no providers") })
for (const name of Object.keys(PROVIDERS).slice(0, AUTHISM ? 1 : Infinity)) {
  const provider = called(name)
  const back = `the callback of ${provider}`
  /** Sets off, and stops the check when the app doesn't lead there. */
  const leave = async (browser: Browser, redirect_url?: string) => {
    needs("/sign-in/:provider")
    const { url, status } = await browser.leave(name, { redirect_url })
    if (!url || !/^https?:/.test(url) || new URL(url).host === new URL(app.origin).host) {
      if (redirect_url !== undefined) return undefined
      throw new NotChecked(`${named(`/sign-in/${name}`).replace("POST", "GET")} answered ${status} and doesn't lead to ${provider}`)
    }
    return url
  }
  const person = (more = {}) => ({ id: newId(), email: newEmail(), ...more })
  const comeIn = async (who_: ReturnType<typeof person>, browser = app.browser()) => {
    await browser.visit(app.providers.approve((await leave(browser))!, who_))
    return browser
  }
  /** Without this, a check below could pass because nothing works at all. */
  const works = async () => {
    if (await who(app, await comeIn(person()))) return
    throw new NotChecked(`the usual way in through ${provider} doesn't work here${app.providers.refused ? `: ${app.providers.refused}` : ". Does the app talk to the pretend one?"}`)
  }

  check("/spec/providers", `${provider}: only the browser that set off can come back`, "sign someone in to the stranger's own account with a link", `${back}: compare the state with the one kept in this browser's cookie`, async () => {
    await works()
    const url = app.providers.approve((await leave(app.browser()))!, person())
    const victim = app.browser()
    await victim.visit(url)
    must(!(await who(app, victim)), "A link from someone else's sign-in worked in another browser")
    // Also for someone who was on their way too, and without a state at all.
    await leave(victim)
    await victim.visit(url)
    must(!(await who(app, victim)), "The state of another sign-in was accepted")
    const bare = new URL(url)
    bare.searchParams.delete("state")
    await victim.visit(bare.toString())
    must(!(await who(app, victim)), "A callback without a state was accepted")
  })

  check("/spec/providers", `${provider}: coming back never leaves the app`, "make a link to your app that ends on the stranger's site", `where ${back} sends people: only paths of your own site`, async () => {
    await works()
    for (const redirect_url of ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", `${app.origin}.evil.example`, `${app.origin}@evil.example`, "javascript:alert(1)"]) {
      const browser = app.browser()
      const url = await leave(browser, redirect_url)
      if (!url) continue
      const to = (await browser.visit(app.providers.approve(url, person()))).headers.get("location")
      if (!to) continue
      const { protocol, hostname } = new URL(to, app.origin)
      must(/^https?:$/.test(protocol) && hostname === new URL(app.origin).hostname, `With ${JSON.stringify(redirect_url)} it ended at ${to}`)
    }
  })

  check("/spec/providers", `${provider}: an address it doesn't vouch for opens nobody's account`, "open an account by typing its address at the provider", `${back}: look at whether the provider verified the email before you match it to an account`, async () => {
    await works()
    const { email, browser } = await member(app)
    const before = await ids(browser)
    const thief = await comeIn(person({ email, verified: false }))
    const now = await ids(thief)
    must((await who(app, thief)) !== email || (now.length && !now.some((id) => before.includes(id))), `${provider} said the address was not verified, and it opened the account that has it`)
  })

  check("/spec/providers", `${provider}: whoever took an address first is out once its owner comes`, "sign up with someone's address before them, and share the account later", `${back}: before you join it to an account whose email nobody confirmed, take out its password and sessions, or refuse`, async () => {
    await works()
    const { email, squatter, inside } = await squat()
    if (!inside) return
    const owner = await comeIn(person({ email }))
    if (!(await who(app, owner))) return
    must(!(await same(app, squatter, owner)), "The one who signed up with the address first is still in the account")
    const again = await signIn(app, email)
    must(!again.is || !(await same(app, again.browser, owner)), "The password of the one who signed up first still opens the account")
  })
}
