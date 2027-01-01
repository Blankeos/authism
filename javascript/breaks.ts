// Breaks the code on purpose, one flaw at a time, and checks that the suite notices each.
// bun breaks.ts [part of a name]     AUTHISM_DATABASE picks the database, as for the suite.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"

type Break = { tests: string; flaw: string; file: string; from: string | RegExp; to: string; onlyOn?: "postgres" | "sqlite"; also?: [file: string, from: string, to: string] }
/** The test files that should notice, then the flaw, the file, and what to change. */
const b = (tests: string, flaw: string, file: string, from: string | RegExp, to: string, onlyOn?: "postgres" | "sqlite", also?: Break["also"]): Break => ({ tests, flaw, file, from, to, onlyOn, also })

const ENDS_LINKS = `    await tx.deleteFrom("auth_token").where("email", "=", link.email).where((is) => is.or([is("user_id", "=", user.id), is("purpose", "=", "sign_in")])).execute()\n`

const BREAKS: Break[] = [
  b("requests", "any site may post", "http.ts", "(origin !== undefined && origin !== settings.url)", "false"),
  b("requests", "Sec-Fetch-Site is ignored", "http.ts", `(site !== undefined && site !== "same-origin" && site !== "none")`, "false"),
  b("requests", "same-site counts as our own", "http.ts", `site !== "none"`, `site !== "none" && site !== "same-site"`),
  b("requests", "the origin may only start like ours", "http.ts", "origin !== settings.url)", "!origin.startsWith(settings.url))"),
  b("requests", "a form's content type is read", "http.ts", `if (type !== "application/json")`, `if (type === "multipart/form-data")`),
  b("requests", "no limit on the body", "http.ts", "size > most", "false"),
  b("requests", "NUL characters reach the database", "http.ts", ` || value.includes("\\0")`, ""),
  b("limits settings", "the first X-Forwarded-For value is believed", "http.ts", "forwarded.at(-settings.trustedProxies)", "forwarded.at(0)"),
  b("limits settings", "X-Forwarded-For is believed without a proxy", "http.ts", "if (settings.trustedProxies === 0) return own", ""),
  b("limits settings", "every IPv6 address counts alone", "http.ts", `if (!address.includes(":")) return address`, "return address"),
  b("limits settings", "IPv4 inside IPv6 is someone else", "http.ts", "if (!mapped) return short", "return short"),
  b("requests", "answers may be cached", "index.ts", `c.header("Cache-Control", "no-store")`, ""),

  b("sign-up", "tokens are stored as they are", "secrets.ts", `createHash("sha256").update(secret).digest("hex")`, "secret"),
  b("sign-up", "a weak password hash", "password.ts", "memoryCost: 19456, timeCost: 2", "memoryCost: 4096, timeCost: 1"),
  b("everywhere", "an unknown address answers at once", "password.ts", "const right =", "if (!stored) return false\n  const right ="),
  b("sign-in", "hashes with old settings stay", "routes-email.ts", "isOutdated(verified) ?", "false ?"),
  b("sign-up", "short passwords", "words.ts", "characters.length < 8", "characters.length < 6"),
  b("sign-up", "length counted in UTF-16 units", "words.ts", "characters.length < 8", "password.length < 8"),
  b("sign-up", "no list of common passwords", "words.ts", "common.has(lower) || ", ""),
  b("sign-up", "your email as your password", "words.ts", `lower === email || lower === email.split("@")[0] || `, ""),
  b("sign-up", "passwords are trimmed", "password.ts", "=> hash(password, COST)", "=> hash(password.trim(), COST)"),
  b("sign-up", "Unicode lower case for emails", "words.ts", `typed.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase())`, "typed.trim().toLowerCase()"),
  b("sign-up", "capitals make another address", "words.ts", ".replace(/[A-Z]/g, (letter) => letter.toLowerCase())", ""),

  b("sign-up", "sign-up says when an address is known", "routes-email.ts", "  mailSignUp(email)\n", `  if (await db.selectFrom("auth_user").select("id").where("email", "=", email).executeTakeFirst()) throw emailTaken()\n  mailSignUp(email)\n`),
  b("sign-up", "the answer waits for the mail", "http.ts", "const done = sleep(0).then(work)", "return work()\n  const done = sleep(0).then(work)", undefined,
    ["routes-email.ts", "  mailReset(email)", "  await mailReset(email)"]),
  b("sign-up", "a known address gets a sign-up link", "mail.ts", "    if (user) return sendTaken(user, email)\n    const token", "    if (user && !user.email_confirmed_at) return sendTaken(user, email)\n    const token"),
  b("everywhere", "links come from the Host header", "mail.ts", "`${url}${page}#token", "`${(globalThis as any).base ?? url}${page}#token", undefined,
    ["routes-email.ts", "  mailReset(email)", `  ;(globalThis as any).base = "http://" + c.req.header("x-forwarded-host"); mailReset(email)`]),
  b("sign-up", "a link never expires", "links.ts", /\.where\("expires_at", ">", now\(\)\)/g, ""),
  b("sign-up", "a link works for any purpose", "links.ts", /\.where\("purpose", ("=", purpose|"in", .+?\(HOURS\))\)/g, ""),
  b("sign-up reset", "a link works twice", "links.ts", /const link = await tx\n    \.deleteFrom\("auth_token"\)\n([\s\S]*?)\.returningAll\(\)/, `const link = await tx.selectFrom("auth_token").selectAll()\n$1`, undefined,
    ["routes-email.ts", ENDS_LINKS, ""]),
  b("sign-up", "two sign-up links wait for each other forever", "routes-email.ts", "    // The user first: its unique email makes two links for one address wait here, before either holds a link.\n", `    await useLink(tx, fields.token, "sign_up")\n`, "postgres",
    ["routes-email.ts", `    if (!user) throw emailTaken()\n    await useLink(tx, fields.token, "sign_up")\n`, "    if (!user) throw emailTaken()\n"]),
  b("sign-up", "looking at a link uses it up", "routes-email.ts", "return c.json({ purpose, email })", `await db.deleteFrom("auth_token").execute()\n  return c.json({ purpose, email })`),
  b("sign-up", "a weak password uses the link up", "routes-email.ts", /(?<="sign_up"\)\n)  needGoodPassword\(fields\.password, email\)/, `  if (fields.password.length < 8) await db.deleteFrom("auth_token").where("email", "=", email).execute()\n  needGoodPassword(fields.password, email)`),

  b("sign-in", "a planted session is adopted", "sessions.ts", "export async function makeSession(tx: Tx, c: Ctx, userId: string, provider: string | null = null): Promise<NewSession> {\n  const token = newSecret()", "export async function makeSession(tx: Tx, c: Ctx, userId: string, provider: string | null = null): Promise<NewSession> {\n  const token = readSecret(c, SESSION) ?? newSecret()"),
  b("sign-in", "the old session stays", "sessions.ts", "await quietly(\"an old session was not ended\", deleteSession(c))\n", ""),
  b("everywhere", "signing out only clears the cookie", "sessions.ts", `    await tx.deleteFrom("auth_session").where("id", "=", session.id).execute()\n`, ""),
  b("sessions", "sessions never expire", "sessions.ts", `.where("expires_at", ">", time)`, ""),
  b("sessions", "sessions slide past 30 days", "sessions.ts", "Math.min(time + IDLE, session.created_at + LONGEST)", "time + IDLE"),
  b("sessions", "sessions don't slide", "sessions.ts", "session.last_used_at <= time - HOUR", "false"),
  b("sessions", "every request writes the session", "sessions.ts", "session.last_used_at <= time - HOUR", "true"),
  b("sign-up settings", "pages can read the cookie", "sessions.ts", "httpOnly: true", "httpOnly: false"),
  b("sign-up settings", "the cookie goes with every request", "sessions.ts", `sameSite: "Lax"`, `sameSite: "None"`),
  b("sign-up settings", "the cookie may travel without https", "sessions.ts", "secure: settings.https", "secure: false"),
  b("sign-up settings", "the cookie has a plain name on https", "sessions.ts", `settings.https ? "__Host-auth_session" : "auth_session"`, `"auth_session"`),
  b("sessions", "you can end anyone's session", "routes-account.ts", `.where("id", "=", id).where("user_id", "=", user.id)`, `.where("id", "=", id)`),
  b("account", "big changes need no fresh sign-in", "sessions.ts", "session.created_at <= now() - FRESH", "false"),
  b("account", "using a session makes it fresh", "sessions.ts", "session.created_at <= now() - FRESH", "session.last_used_at <= now() - FRESH"),

  b("reset account", "a reset leaves sessions alone", "sessions.ts", `await tx.deleteFrom("auth_session").where("user_id", "=", userId).where("id", "!=", except).execute()`, ""),
  b("reset account", "a reset leaves other links alone", "routes-email.ts", ENDS_LINKS, ""),
  b("account", "a new password leaves an email change waiting", "sessions.ts", `  await tx.deleteFrom("auth_token").where("user_id", "=", userId).where("purpose", "!=", "reset_password").execute()\n`, ""),
  b("reset account", "the old password slips in during a reset", "routes-email.ts", `.where("password_hash", "=", verified)`, ""),
  b("reset account", "a reset link opens an address that moved", "links.ts", `is.and([is("email", "=", link.email), is.or([is("id", "=", link.user_id), is("from_mail", "=", 0)])])`, `is("id", "=", link.user_id)`),
  b("account", "anyone may finish an email change", "routes-account.ts", "if (link.user_id !== current.user.id) throw invalidToken()", ""),
  b("account", "the notice goes to the new address", "routes-account.ts", "mailNotice(old,", "mailNotice(user,"),
  b("reset", "an ended session can still make changes", "sessions.ts", "if (!held || !alive)", "if (!held)"),
  b("account", "taken addresses crash", "routes-account.ts", "throw isTaken(error) ? emailTaken() : error", "throw error"),

  b("linking", "any email links by itself", "providers.ts", "email: verified ? email : null", "email: email"),
  b("linking", "linking can't be turned off", "routes-providers.ts", " && settings.linkByEmail", ""),
  b("linking", "matching emails never link", "routes-providers.ts", "person.email && settings.linkByEmail", "false"),
  b("linking", "an earlier holder's provider outlives the reset", "routes-email.ts", "user.from_mail ? [] : await takeBack(tx, c, user.id)", "[] as string[]"),
  b("linking codes", "a reset lets them link themselves again", "sessions.ts", "...(gone.some((name) => name !== PASSWORD) && { auto_link: 0 })", ""),
  b("linking reset", "every reset unlinks everything", "routes-email.ts", "user.from_mail ? [] : await takeBack(tx, c, user.id)", "await takeBack(tx, c, user.id)"),
  b("linking", "a new email forgets what was unlinked", "routes-account.ts", "{ email: link.email, email_confirmed_at", "{ email: link.email, auto_link: 1, email_confirmed_at"),
  b("linking", "whoever came first kills the owner's reset links", "sessions.ts", `.where("purpose", "!=", "reset_password")`, ""),
  b("linking", "adding an email leaves the account up for grabs", "routes-account.ts", " email_confirmed_at: now(), from_mail: 1", " email_confirmed_at: now()"),
  b("settings", "a tenant's name that can never match", "settings.ts", "if (claim && !any", "if (false && claim && !any"),
  b("linking", "nobody hears who else is linked", "routes-providers.ts", `"unlink", others)`, `"unlink", [])`),
  b("providers", "another Microsoft tenant comes in", "providers.ts", "look({ claims }, claim) !== client.values[part]", "false"),
  b("providers", "a token in the log, inside a parser's error", "providers.ts", `    throw new Error("did not answer in JSON")`, "    return JSON.parse(text)"),
  b("providers", "a code in the log", "providers.ts", "  const late = AbortSignal.timeout(25_000)\n", "  console.log(code)\n  const late = AbortSignal.timeout(25_000)\n"),
  b("providers", "ids run into each other", "providers.ts", `.replaceAll(":", "%3A")`, ""),
  b("linking", "what was unlinked links itself again", "routes-account.ts", "set({ auto_link: 0 })", "set({ updated_at: now() })"),
  b("linking", "a reset forgets what was unlinked", "routes-email.ts", "    await endEverything(tx, user.id)\n    // Codes", `    await tx.updateTable("auth_user").set({ auto_link: 1 }).where("id", "=", user.id).execute()\n    await endEverything(tx, user.id)\n    // Codes`),
  b("linking", "nobody is told about a link", "routes-providers.ts", "if (joined) mailNotice", "if (false) mailNotice"),
  b("linking", "an address nobody proved is kept", "routes-providers.ts", "email: person.email, email_confirmed_at", "email: person.email ?? person.claimed, email_confirmed_at"),
  b("linking", "a password without an email", "routes-account.ts", "if (!email) throw", "if (false) throw"),
  b("linking", "nobody hears why they got a second account", "routes-providers.ts", "if (person.claimed && (await hasAccount(tx, person.claimed)))", "if (false)"),
  b("providers linking", "one doubt is not enough", "providers.ts", "client.verified?.every((check)", "client.verified?.some((check)"),
  b("providers linking", "every reason is needed", "providers.ts", "check.any.some(", "check.any.every("),
  b("providers linking", "a word counts as true", "providers.ts", "check.is.some((wanted) => wanted === value)", "check.is.some((wanted) => String(wanted) === String(value))"),
  b("linking", "gmail.com anywhere at the end", "providers.ts", "value.toLowerCase().endsWith(check.ends)", `value.toLowerCase().endsWith(check.ends.replace("@", ""))`),
  b("providers", "the issuer is ignored", "providers.ts", "fill(issuer, { claims }) === claims.iss", "true"),
  b("providers", "the audience is ignored", "providers.ts", "audience !== client.id", "false"),
  b("providers", "one of many audiences is enough", "providers.ts", "audience !== client.id", "![claims.aud].flat().includes(client.id)"),
  b("providers", "an old ID token is fine", "providers.ts", `typeof claims.exp !== "number" || claims.exp <= time - 60`, "false"),
  b("providers", "the nonce is ignored", "providers.ts", "claims.nonce !== nonce", "false"),
  b("providers", "a missing id becomes a word", "providers.ts", "!Number.isSafeInteger(value)) throw", "false) throw"),
  b("providers", "two people in one sign-in", "providers.ts", "told.user.sub !== told.claims.sub", "false"),
  b("providers", "anyone's discovery document", "providers.ts", "told?.issuer !== issuer", "false"),
  b("providers", "discovery may name any address", "providers.ts", " || !settings.isSafeAddress(told[field], true)", ""),
  b("providers", "a picture may be a script", "words.ts", `url.protocol === "https:" && !url.username`, "true"),
  b("providers", "an app may post to a callback", "routes-providers.ts", "  if (!postsBack(name)) return next()\n  if (isApp(c)) throw badRequest()\n", "  if (!postsBack(name)) return next()\n"),
  b("apps", "an app's address on the site itself, with a dot", "settings.ts", "samePlace(one) === samePlace(url)", "new URL(one).origin === url"),
  b("organizations", "without mail a link that opens the account is printed", "routes-email.ts", "  if (!mailIsOn) return\n", ""),
  b("organizations", "an organization's id that can't be one asks for a sign-in first", "routes-organizations.ts", "  if (!/^[a-z0-9]{1,64}$/.test(id)) throw notFound()\n", ""),
  b("providers", "any provider may post back", "routes-providers.ts", "if (!postsBack(name)) return next()", ""),
  b("providers", "Apple's email lands in the address", "routes-providers.ts", `["state", "code", "error", ...extras(name)]`, `["state", "code", "error", "user", ...extras(name)]`),
  b("providers", "no PKCE", "providers.ts", "...(client.pkce && { code_challenge: challengeOf(verifier),", "...(client.pkce && {"),
  b("providers", "another browser may finish", "routes-providers.ts", `.where("browser_hash", "in", browsers.map(hashSecret))`, ""),
  b("providers", "another browser uses the visit up", "routes-providers.ts", "if (!state || !browsers.length) return undefined", `if (state && !browsers.length) await db.deleteFrom("auth_flow").where("state_hash", "=", hashSecret(state)).execute()\n  if (!state || !browsers.length) return undefined`),
  b("providers", "a visit never expires", "routes-providers.ts", `.where("expires_at", ">", now())`, ""),
  b("providers", "one provider's visit ends at the other", "routes-providers.ts", `.where("provider", "=", name).where("expires_at"`, `.where("expires_at"`),
  b("providers", "a visit works twice", "routes-providers.ts", ".deleteFrom(\"auth_flow\")\n", ".selectFrom(\"auth_flow\").selectAll()\n"),
  b("providers", "coming back may leave the app", "routes-providers.ts", " || !isPathHere(path)", ""),
  b("providers", "// may follow", "routes-providers.ts", "(?!\\/)", ""),
  b("providers", "a backslash may follow", "routes-providers.ts", ` && !path.includes("\\\\")`, ""),
  b("providers", "the provider's error is repeated", "routes-providers.ts", `isCancel(name, error) ? "sign_in_cancelled" : "sign_in_failed"`, "error as any"),
  b("providers", "the id alone names a person", "routes-providers.ts", `.where("provider", "=", name).where("provider_user_id"`, `.where("provider_user_id"`),
  b("account", "linking needs no fresh sign-in", "routes-providers.ts", "const current = await needFreshUser(c)\n  return c.json({ url", "const current = (await currentUser(c))!\n  return c.json({ url"),
  b("linking", "a link ends in whoever is signed in", "routes-providers.ts", "if (current?.user.id !== userId) throw new Failed(\"sign_in_expired\")", "if (!current) throw new Failed(\"sign_in_expired\")\n  userId = current.user.id"),
  b("linking", "someone else's Google can be linked", "routes-providers.ts", "?.user_id === id ? \"there\" : null", "?.user_id ? \"there\" : null"),
  b("providers", "redirects are followed with the secret", "providers.ts", `redirect: "manual"`, `redirect: "follow"`),
  b("providers", "the last way in can go", "routes-account.ts", "if (!others && ", "if (false && "),
  b("providers", "two ways in can go at once", "sessions.ts", `.updateTable("auth_user").set({ updated_at: now() }).where("id", "=", user.id).returningAll()\n    .executeTakeFirst()\n  const alive`, `.selectFrom("auth_user").selectAll().where("id", "=", user.id)\n    .executeTakeFirst()\n  const alive`, "postgres"),

  b("settings", "missing mail turns confirmation off by itself", "settings.ts", `env("AUTH_CONFIRM_EMAIL") ?? "on"`, `env("AUTH_CONFIRM_EMAIL") ?? (env("SMTP_HOST") ? "on" : "off")`),
  b("settings", "mails printed in production", "settings.ts", `value === "terminal" && url.startsWith("https:")`, "false"),
  b("unconfirmed", "confirmation is off and nobody is told", "index.ts", "if (!mustConfirm) console", "if (false) console"),
  b("unconfirmed", "an unproven address counts as proven", "routes-email.ts", "email_confirmed_at: null", "email_confirmed_at: now()"),
  b("unconfirmed", "an old unproven account signs in as if proven", "routes-email.ts", "made: mustProve(user) ? null :", "made: false ? null :"),
  b("unconfirmed", "a linked Google skips the confirming", "routes-providers.ts", "made: mustProve(user) ? null :", "made: false ? null :"),
  b("unconfirmed", "a squatter's Google outlives the proof", "sessions.ts", `.where("provider", "!=", own).returning`, `.where("provider", "=", PASSWORD).returning`),
  b("linking", "the slower of two first visits is sent away", "routes-providers.ts", `error.code !== "account_exists" ||`, "true ||", "postgres"),
  b("linking", "nobody hears what a reset unlinked", "routes-email.ts", "gone ? `Your password", "false ? `Your password"),
  b("linking", "anyone's own GitLab is as good as gitlab.com", "providers.json", `"gitlab.com"\n        ]`, `"gitlab.com", "git.example.com"\n        ]`),
  b("linking", "Google is sure of every address", "providers.json", `"ends": "@gmail.com"`, `"ends": ""`),
  b("providers", "half an address is a picture", "providers.ts", "  } catch {\n    return null\n  }\n}\n\nasync function tradeCode", "  } catch {\n    return text\n  }\n}\n\nasync function tradeCode"),
  b("unconfirmed", "a reset proves nothing", "sessions.ts", "email_confirmed_at: now(), from_mail: 1, ...(gone", "updated_at: now(), ...(gone"),
  b("unconfirmed", "a changed address stays unproven", "routes-account.ts", "email: link.email, email_confirmed_at: now(),", "email: link.email,"),
  b("unconfirmed", "Google opens an account nobody proved", "routes-providers.ts", /\.where\("email_confirmed_at", "is not", null\)\.where\("auto_link", "=", 1\)/, ""),
  b("unconfirmed", "strangers get notices", "mail.ts", "user.email && user.email_confirmed_at", "user.email"),
  b("unconfirmed", "the real owner is told they have an account", "mail.ts", "if (!user.email_confirmed_at) return sendConfirm", "if (false) return sendConfirm"),
  b("sign-up account", "a proven account gets a link nobody asked for", "mail.ts", "if (!user.email_confirmed_at) return sendConfirm", "if (true) return sendConfirm"),
  b("unconfirmed", "a reset elsewhere ends the links of an old address", "routes-email.ts", `.where("email", "=", link.email).where((is) => is.or([is("user_id", "=", user.id), is("purpose", "=", "sign_in")]))`, `.where("user_id", "=", user.id)`),
  b("linking", "a copied cookie survives an unlink", "routes-account.ts", "await changeToken(tx, current.session.id)", "{ token: \"\", session: current.session }", undefined, ["routes-account.ts", "  sendSession(c, changed.token, changed.session)\n", ""]),
  b("linking", "unlinking makes the session fresh again", "sessions.ts", "set({ token_hash: hashSecret(token) })", "set({ token_hash: hashSecret(token), created_at: now() })"),
  b("linking", "a request under way outlives its cookie", "sessions.ts", `.where("id", "=", session.id).where("token_hash", "=", session.token_hash).executeTakeFirst()`, `.where("id", "=", session.id).executeTakeFirst()`),
  b("unconfirmed", "endless accounts from one address", "routes-email.ts", "  await countSignUp(networkOf(addressOf(c)))\n", ""),
  b("unconfirmed", "weak passwords when nobody confirms", "routes-email.ts", /(needEmail\(fields\.email\)\n)  needGoodPassword\(fields\.password, email\)\n/, "$1"),
  b("unconfirmed", "an old session renews itself for ever", "routes-account.ts", "if (mustProve(current.user) || mustShowInbox(current.user))", "if (mustShowInbox(current.user))"),
  b("linking", "an identity removed a moment ago still opens", "routes-providers.ts", "if (!user || (await findIdentity(tx, name, person))?.user_id !== known.user_id)", "if (!user)", "postgres"),
  b("reset", "nobody hears what is still linked", "routes-email.ts", "    linked,", "    [],"),
  b("providers", "null is not the same as nothing", "routes-providers.ts", `asked ?? "/"`, `asked === undefined ? "/" : asked`),
  b("sessions", "a browser's name is read byte by byte", "sessions.ts", `Buffer.from(raw, "latin1").toString("utf8")`, "raw"),
  b("limits", "guesses are not counted", "limits.ts", "if (row.count > most)", "if (false)", undefined, ["limits.ts", "if (full) throw", "if (false) throw"]),
  b("limits", "guesses at the same moment are not counted", "limits.ts", "if (row.count > most)", "if (false)", "postgres"),
  b("limits", "guesses are counted after a look", "limits.ts", "  const time = now()\n", `  const time = now()\n  const before = await db.selectFrom("auth_limit").selectAll().where("key", "=", key).executeTakeFirst()\n`, "postgres",
    ["limits.ts", "ELSE auth_limit.count + 1 END`", "ELSE ${before?.count ?? 0} + 1 END`"]),
  b("limits", "limits never end", "limits.ts", "auth_limit.resets_at <= ${time}", "1 = 0"),
  b("limits", "a correct password doesn't clear the count", "limits.ts", "=> forgive(`sign_in:${email}:${network}`)", `=> forgive("nothing")`),
  b("limits", "the owner signing in hands out new guesses", "limits.ts", "=> forgive(`sign_in:${email}:${network}`)", "=> forgive(`sign_in:${email}:${network}`, `sign_in_email:${email}`)"),
  b("limits", "a reset leaves the account paused", "routes-email.ts", "await forgiveReset(", "await forgiveSignIn("),
  b("limits", "no limit per account from everywhere", "limits.ts", "if (email) await count({ key: `sign_in_email:", "if (false) await count({ key: `sign_in_email:"),
  b("limits", "no limit per address", "limits.ts", "  await count({ key: `sign_in_address:${network}`, most: 100, seconds: 15 * MINUTE })\n", "", undefined,
    ["limits.ts", "  await look({ key: `sign_in_address:${network}`, most: 100 })\n", ""]),
  b("limits", "a blocked address still writes a row per email", "limits.ts", "  await look({ key: `sign_in_address:${network}`, most: 100 })\n", ""),
  b("limits", "sign-up mails use up the resets", "limits.ts", "`mail:${kind}:${email}`", "`mail:${email}`"),
  b("sign-in", "a second sign-in loses to a new hash", "routes-email.ts", "(await tryPassword(c, email, password)) ?? (await tryPassword(c, email, password))", "await tryPassword(c, email, password)"),
  b("requests", "no body rules where no field is asked for", "index.ts", "auth.use(readBody)\n", `auth.use((c, next) => /sign-out|user/.test(c.req.path) ? next() : readBody(c, next))\n`),
  b("linking", "unlinking leaves the others signed in", "routes-account.ts", "await endEverything(tx, user.id, current.session.id)", ""),
  b("account", "a notice sends people to a reset that can't help", "routes-account.ts", `account was changed.", "contact")`, `account was changed.", "reset")`),
  b("settings", "a database address nobody can read", "settings.ts", "databaseUrl: databaseUrl()", `databaseUrl: needed("DATABASE_URL")`),
  b("reset", "two reset links wait for each other forever", "routes-email.ts", "    // Once more, now that nobody else can change the account.\n", `    await useLink(tx, token, "reset_password")\n`, "postgres",
    ["routes-email.ts", `    if (!user) throw invalidToken()\n    await useLink(tx, token, "reset_password")\n`, "    if (!user) throw invalidToken()\n"]),
  b("limits", "no limit on mail to one inbox", "limits.ts", "  fits({ key: `mail:${kind}:${email}`, most: 5, seconds: HOUR }, on)", "  Promise.resolve(Boolean(on))"),
  b("limits", "only known addresses are limited", "routes-email.ts", "await countSignIn(network, email)", `await countSignIn(network, email && (await db.selectFrom("auth_user").select("id").where("email", "=", email).executeTakeFirst()) ? email : null)`),

  b("sign-in reset", "a password in the log", "routes-email.ts", "await countSignIn(network, email)", "console.log(typed, password)\n  await countSignIn(network, email)"),
  b("sign-in reset", "a token in the log", "links.ts", "const time = now()", "const time = now()\n  console.log(token)"),
  b("settings", "a setting's value in the error", "settings.ts", "throw new Error(`${name} ${why}`)", "throw new Error(`${name} ${why} ${process.env.GOOGLE_CLIENT_SECRET}`)"),
  b("settings", "plain http in production", "settings.ts", `(url.protocol === "http:" && isThisMachine(url.hostname))`, `url.protocol === "http:"`),
  b("settings", "a pretend provider anywhere", "settings.ts", "if (value && !isThisMachine(readUrl(name, value).hostname))", "if (false)"),
  b("settings", "a pretend provider in production", "settings.ts", `if (value && url.startsWith("https:"))`, "if (false)"),
  b("linking", "an earlier holder chooses a password that stays", "routes-account.ts", "if (mustProve(current.user) || mustShowInbox(current.user))", "if (mustProve(current.user))"),
  b("linking", "an earlier holder takes the account to their own address", "routes-account.ts", "  if (mustShowInbox(user)) {", "  if (false) {"),
  b("linking", "a first reset keeps a provider that was swapped", "routes-account.ts", `    await tx.updateTable("auth_session").set({ provider: null }).where("user_id", "=", user.id).where("provider", "=", provider).execute()\n`, ""),
  b("linking", "a server that is gone counts as a way in", "providers.ts", "parts[place] === asPart(value)", "true"),
  b("limits", "resets are used up before there is an account", "routes-email.ts", "  mailReset(email)", "  await makeCountedLink(\"reset_password\", email, null)\n  mailReset(email)", undefined,
    ["routes-email.ts", "import { invalidToken, opensWith", "import { invalidToken, makeCountedLink, opensWith"]),
  b("limits", "mails without a link use up the sign-ups", "mail.ts", `hasRoom("account_exists", email)`, `hasRoom("sign_up", email)`),
  b("limits", "a finished reset still counts", "limits.ts", ", `mail:reset_password:${email}`)", ")"),
  b("linking", "another company's Microsoft counts as a way in", "providers.ts", " || path === claim)", ")"),
  b("limits", "a full limit still writes", "limits.ts", "  await look({ key, most }, on)\n", ""),
  b("providers", "broken bytes name a person", "providers.ts", ` || value.includes("\\ufffd")`, ""),
  b("providers", "a broken list of emails is an empty one", "providers.ts", `if (!Array.isArray(answer)) throw new Error("unexpected answer")`, "if (!Array.isArray(answer)) return undefined"),
  b("settings", "a mail server's settings without its name", "settings.ts", "return lonely ?", "return false && lonely ?"),
  b("reset", "a reset signs another account out", "routes-email.ts", "  await forgiveReset(", "  c.header(\"Set-Cookie\", \"auth_session=; Path=/; Max-Age=0\")\n  await forgiveReset("),
  b("limits", "strangers use up your change of email", "limits.ts", "`mail:change_email:${userId}:${email}`", "`mail:change_email:${userId && email}`"),
  b("linking", "nobody hears that a password still opens it", "accounts.ts", `(name === PASSWORD ? "A password" : nameOf(name))`, "nameOf(name)"),
  b("linking", "a first reset takes out the provider you came with", "sessions.ts", `(await cameWith(tx, c, userId)) ?? ""`, `""`),
  b("linking", "any browser that is signed in keeps its provider", "sessions.ts", `.where("user_id", "=", userId).where("expires_at", ">", now())`, `.where("expires_at", ">", now())`),
  b("linking", "deleting the account ends the owner's link", "links.ts", `is.or([is("id", "=", link.user_id), is("from_mail", "=", 0)])`, `is("id", "=", link.user_id)`),
  b("linking", "an old link opens an account that was proven since", "links.ts", `is.or([is("id", "=", link.user_id), is("from_mail", "=", 0)])`, `is("email", "=", link.email)`),
  b("linking", "another GitLab's user 7 is the same person", "providers.json", `      "settings.domain",\n      "claims.sub"`, `      "claims.sub"`),
  b("providers", "half an emoji names a person", "providers.ts", " || !value.isWellFormed()", ""),
  b("providers", "rounded numbers name a person", "providers.ts", "!Number.isSafeInteger(value)) throw", "!Number.isInteger(value)) throw"),
  b("providers", "only access_denied is a cancel", "providers.ts", ` || clients.get(name)?.cancelled?.includes(error) === true`, ""),
  b("providers", "two errors in one address", "routes-providers.ts", `part && !new URLSearchParams(part).has(name)`, "part"),
  b("providers", "a look with HEAD uses the visit up", "routes-providers.ts", ` || c.req.method === "HEAD"`, ""),
  b("providers", "our own trouble leaves people on a blank page", "routes-providers.ts", "if (!(error instanceof Failed)) report(", "if (!(error instanceof Failed)) throw error\n    if (!(error instanceof Failed)) report("),
  b("providers", "a huge form is read as an empty one", "routes-providers.ts", "if (!bytes) throw tooLarge()", "if (!bytes) return c.redirect(settings.url, 303)"),
  b("providers", "an issuer needs an address for its users", "providers.ts", "told.userinfo_endpoint === undefined ?", "false ?"),
  b("providers", "what the issuer put in its address is lost", "providers.ts", "    ...Object.fromEntries(url.searchParams),\n", ""),
  b("providers", "a secret in the log, inside an address", "providers.ts", "const res = await fetch(url, {", "console.log(url)\n  const res = await fetch(url, {"),
  b("settings", "a provider's name may be several lines", "settings.ts", ` && !/\\p{Cc}/u.test(value)`, ""),
  b("settings", "a provider that is off seems unknown", "routes-providers.ts", "if (!isOn(name)) throw notSetUp()\n  if (isApp(c)) throw badRequest()\n  let flow", "if (!isOn(name)) return next()\n  let flow"),
  b("settings", "GitHub's secret in the error", "settings.ts", "throw new Error(`${name} ${why}`)", "throw new Error(`${name} ${why} ${process.env.GITHUB_CLIENT_SECRET}`)"),
  b("settings", "spaces belong to a setting", "settings.ts", "process.env[name]?.trim()", "process.env[name]"),
  b("trouble", "an issuer is asked for every visit", "providers.ts", "    found.set(name, { client: ready, at: now() })\n", ""),
  b("trouble", "whoever comes later waits longer", "providers.ts", "const asked = asking.get(name) ??", "const asked = asking.get(name)?.catch(() => {}).then(() => readDiscovery(client)) ??"),
  b("trouble", "trouble after a reset answers 500", "limits.ts", `quietly("a limit was not cleared", db`, `(db`),
  b("trouble", "the mail server's words in the log", "mail.ts", "[code, responseCode].filter(Boolean).join(\" \")", "arguments[0]"),
  b("trouble", "a connection for every mail", "mail.ts", "  pool: true,\n  maxConnections,\n  maxMessages,\n", ""),
  b("trouble", "a mail on a connection that was closed without a word is lost", "mail.ts", `      if (connection === transport && !responseCode && BROKEN.includes(code ?? "")) continue\n`, ""),
  b("trouble", "a mail that has to wait for a new connection is lost", "mail.ts", "      if (!last && responseCode >= 400 && responseCode < 500) continue\n", ""),
  b("trouble", "no mail to an IPv6 address", "settings.ts", `host: host.replace(/^\\[(.*)\\]$/, "$1")`, "host"),
  b("trouble", "the last mails are lost", "http.ts", "  const late = sleep(10_000)\n", "  if (going) return\n  const late = sleep(10_000)\n"),
  b("limits", "sign-ins are never counted per address", "limits.ts", "  await count({ key: `sign_in_address:${network}`, most: 100, seconds: 15 * MINUTE })\n", ""),
  b("limits", "no limit on hashing with a session", "routes-account.ts", "  await countPassword(current.user.id)\n", ""),
  b("limits", "no limit on hashing with a reset link", "routes-email.ts", "  await countPassword(link.token_hash)\n", ""),
  b("limits", "no limit on hashing with a sign-up link", "routes-email.ts", "  await countPassword(token_hash)\n", ""),
  b("requests", "the limit is heard before the sign-in", "routes-providers.ts", "  const current = await needFreshUser(c)\n  return c.json({ url", "  await countStart(networkOf(addressOf(c)))\n  const current = await needFreshUser(c)\n  return c.json({ url"),
  b("providers", "another site can start a sign-in", "routes-providers.ts", `!["same-origin", "none", undefined].includes(c.req.header("sec-fetch-site"))`, "false"),
  b("providers", "reading ahead sets off for the provider", "routes-providers.ts", ` && !c.req.header("sec-purpose")?.startsWith("prefetch")`, ""),
  b("providers", "a picture sets off for the provider", "routes-providers.ts", ` && (c.req.header("sec-fetch-dest") ?? "document") === "document"`, ""),
  b("providers", "a look sets off for the provider", "routes-providers.ts", `c.req.method !== "HEAD" && (c.req.header`, "(c.req.header"),
  b("limits", "a full limit ends as trouble", "routes-providers.ts", `full ? "too_many_requests" : "sign_in_failed"`, `"sign_in_failed"`),
  b("codes", "any browser may use a code", "codes.ts", "`${browser}.${code}`", "code"),
  b("codes", "a leaked table gives the codes away", "codes.ts", `createHmac("sha256", settings.codeKey!)`, `new Bun.CryptoHasher("sha256")`),
  b("codes", "a code works twice", "codes.ts", `    .deleteFrom("auth_token")\n`, `    .selectFrom("auth_token").select("email")\n`, undefined, ["codes.ts", `    .returning("email")\n`, ""]),
  b("codes", "a code never expires", "codes.ts", /\.where\("expires_at", ">", now\(\)\)/g, ""),
  b("codes", "as many tries as you like", "routes-email.ts", "!(await countTry(network, browser))", "!(await countTry(network, browser)) && false"),
  b("codes", "made-up cookies are not counted", "limits.ts", "  await count({ key: `sign_in_address:${network}`, most: 100, seconds: 15 * MINUTE })\n  return inTime", "  return inTime"),
  b("codes", "endless codes to one inbox", "limits.ts", "  await count({ key: `mail:sign_in:${email}`, most: 10, seconds: HOUR })\n", ""),
  b("codes", "one stranger uses up the owner's codes", "limits.ts", "`mail:sign_in:${email}:${network}`, most: 5", "`mail:sign_in:${email}`, most: 5"),
  b("codes", "a stranger's password outlives the code", "routes-email.ts", "first ? await takeBack(tx, c, user.id) : []", "[] as string[]"),
  b("codes", "a stranger stays signed in after the code", "routes-email.ts", "if (first) await endEverything(tx, user.id)", ""),
  b("codes", "a code takes out what a provider proved", "routes-email.ts", "const first = isUnproven(user)", "const first = !user.from_mail"),
  b("codes", "nobody hears what else opens the account", "routes-email.ts", "if (others.length) mailNotice", "if (false) mailNotice"),
  b("codes", "the slower of two first codes fails", "routes-email.ts", "(await comeInWithCode(c, sent)) ?? (await comeInWithCode(c, sent))", "await comeInWithCode(c, sent)", "postgres"),
  b("codes", "a reset leaves the codes", "routes-email.ts", `, is("purpose", "=", "sign_in")`, ""),
  b("codes", "a code counts as a way in without the inbox", "routes-account.ts", "settings.codeKey && user.from_mail", "settings.codeKey"),
  b("codes", "a code is no way in", "routes-account.ts", "!(settings.codeKey && user.from_mail)", "true"),
  b("linking", "an unlink keeps someone in who signs out", "sessions.ts", `.where("id", "=", session.id).execute()\n  })`, `.where("token_hash", "=", hashSecret(token!)).execute()\n  })`, "postgres"),
  b("requests", "an id that can't be one asks for a sign-in first", "routes-account.ts", `  if (!/^[a-z0-9]{1,64}$/.test(id)) throw notFound()\n  const current = await needUser(c)\n`, `  const current = await needUser(c)\n  if (!/^[a-z0-9]{1,64}$/.test(id)) throw notFound()\n`),
  b("organizations", "what was typed is looked at before whether there is mail", "routes-organizations.ts", `  needMail()\n  const fields = readFields(c, "email", "role")\n  const role = needRole(fields.role)\n`, `  const fields = readFields(c, "email", "role")\n  const role = needRole(fields.role)\n  needMail()\n`),
  b("organizations", "an invitation goes with an account that has its address", "routes-account.ts", `    await tx.deleteFrom("auth_user")`, `    if (settings.organizations) await tx.deleteFrom("auth_invitation").where("email", "=", user.email ?? "").execute()\n    await tx.deleteFrom("auth_user")`),
  b("linking", "a notice names what opens nothing", "accounts.ts", "opens(one.provider, one.provider_user_id)", "true"),
  b("linking", "a password waits for a mail that can't come", "routes-account.ts", "    needMail()\n    // The link", "    // The link"),
  b("linking", "a new password forgets the provider", "routes-account.ts", /current\.session\.provider\) \}(?=\n  \}\)\n  mailNotice\(user, "Your password)/, "null) }"),
  b("chosen", "what is off the list stays linked for good", "routes-account.ts", "if (provider === PASSWORD || !linked", "if (provider === PASSWORD || !opens(provider, \"\") || !linked"),
  b("reset", "a dead reset link looks fine", "links.ts", /  if \(link\.purpose === "reset_password".+\n/, ""),
  b("reset", "a link that was not saved counts", "links.ts", "hasRoom(purpose, email, tx)", "hasRoom(purpose, email)", "postgres"),
  b("trouble", "trouble with the old session undoes a sign-in", "sessions.ts", `await quietly("an old session was not ended", deleteSession(c))`, "await deleteSession(c)"),
  b("trouble", "a closed log ends requests", "http.ts", "  console.error(`auth: ${what}", "  require(\"node:fs\").writeSync(2, `auth: ${what}"),
  b("trouble", "a mail is not tried a moment later", "mail.ts", "[newConnection, 0], [newConnection, 1000], [newConnection, 3000, true]", "[newConnection, 0, true]"),
  b("trouble", "every visitor asks the issuer", "providers.ts", "asking.get(name) ?? ", ""),
  b("providers", "no access token is fine", "providers.ts", `typeof answer?.access_token !== "string" || !answer.access_token`, `typeof answer !== "object" || answer === null`),
  b("providers", "an ID token need not say when it was made", "providers.ts", `typeof claims.iat !== "number" || `, ""),
  b("providers", "a path with a space", "routes-providers.ts", "[!-~]*$", "[ -~]*$"),
  b("codes", "the password can be unlinked", "routes-account.ts", "provider === PASSWORD || !linked", "!linked"),
  b("codes", "pages can read the cookie of a code", "sessions.ts", "setCookie(c, CODE, secret, { ...shared,", "setCookie(c, CODE, secret, { ...shared, httpOnly: false,"),
  b("settings", "the cookie of a code has a plain name on https", "sessions.ts", `settings.https ? "__Host-auth_code" : "auth_code"`, `"auth_code"`),
  b("codes", "a code in the log", "routes-email.ts", "  const network = networkOf(addressOf(c))\n  if (!browser", "  const network = networkOf(addressOf(c))\n  console.log(code)\n  if (!browser"),
  b("codes", "codes without a key", "routes-email.ts", "if (!settings.codeKey) throw", "if (false) throw"),
  b("codes", "a short key for codes", "settings.ts", "key.length === 32 && ", ""),
  b("codes", "codes with nothing to send them", "settings.ts", `if (!env("SMTP_HOST") && env("AUTH_CONFIRM_EMAIL") !== "terminal") refuse`, "if (false) refuse"),
  b("apps", "an app address may only start like one on the list", "routes-providers.ts", "settings.appUrls.includes(asked)", "settings.appUrls.some((one) => asked.startsWith(one))"),
  b("apps", "http will do for an app's https address", "routes-providers.ts", "settings.appUrls.includes(asked)", `settings.appUrls.includes(asked.replace(/^http:/, "https:"))`),
  b("apps", "a dot in an app's own scheme stands for anything", "routes-providers.ts", "settings.appUrls.includes(asked)", 'settings.appUrls.some((one) => one === asked || (!one.startsWith("https:") && new RegExp(`^${one}$`).test(asked)))'),
  b("apps", "any address may be an app's", "routes-providers.ts", `typeof asked === "string" && settings.appUrls.includes(asked)`, `typeof asked === "string" && URL.canParse(asked)`),
  b("apps", "an app needs no challenge", "routes-providers.ts", `if (!toApp || !/^[A-Za-z0-9_-]{43}$/.test(challenge ?? "") ||`, `if (!toApp ||`),
  b("apps", "a plain challenge will do", "routes-providers.ts", `(method ?? "S256") !== "S256"`, "false"),
  b("apps", "a page may ask for a code in its address", "routes-providers.ts", "if (!toApp || !/^[A-Za-z0-9_-]{43}$/", "if (!/^[A-Za-z0-9_-]{43}$/"),
  b("apps", "the verifier isn't looked at", "apps.ts", `.where("code_challenge", "=", challengeOf(verifier))`, ""),
  b("apps", "a wrong verifier uses the code up", "apps.ts", "  if (!row) throw invalidAppCode()\n  return row", `  if (!row) {\n    await db.deleteFrom("auth_token").where("token_hash", "=", hashSecret(code)).execute()\n    throw invalidAppCode()\n  }\n  return row`),
  b("apps", "an app's code works twice", "apps.ts", `tx.deleteFrom("auth_token").where("token_hash", "=", token_hash).where("expires_at", ">", now()).returning("token_hash")`, `tx.selectFrom("auth_token").where("token_hash", "=", token_hash).select("token_hash")`),
  b("apps", "an app's code never ends", "apps.ts", /\.where\("expires_at", ">", now\(\)\)/g, ""),
  b("apps", "an app's code lives an hour", "apps.ts", "const LIVES = 60", "const LIVES = 3600"),
  b("apps", "an app's code is stored as it is", "apps.ts", "token_hash: hashSecret(code)", "token_hash: code", undefined, ["apps.ts", `.where("token_hash", "=", hashSecret(code))`, `.where("token_hash", "=", code)`]),
  b("apps", "a code for linking signs in", "apps.ts", `.where("purpose", "=", purpose)`, "", undefined, ["routes-providers.ts", `where("id", "=", row.user_id)`, `where("id", "=", row.user_id ?? (await findIdentity(tx, row.provider!, { id: row.provider_user_id! }))!.user_id)`]),
  b("apps", "a code for GitHub links Google", "routes-providers.ts", "  if (row.provider !== name) throw invalidAppCode()\n", ""),
  b("apps", "the app's flow signs the phone's browser in", "routes-providers.ts", `      if (typeof made === "string") return`, `      if (typeof made === "string") await signIn(c, await db.transaction().execute((tx) => makeSession(tx, c, user.id, name)))\n      if (typeof made === "string") return`),
  b("apps", "an app is stopped when the browser says cross-site", "routes-providers.ts", `if (!toApp && !["same-origin"`, `if (!["same-origin"`),
  b("apps", "an app's trouble ends on the web page", "routes-providers.ts", "flow?.user_id || flow?.code_challenge ?", "flow?.user_id ?"),
  b("apps", "a full limit is not told to the app", "routes-providers.ts", `withQuery(toApp ? redirect_url : "/sign-in"`, `withQuery("/sign-in"`),
  b("apps", "pages can pass for an app", "http.ts", `if (c.req.header("origin") !== undefined || c.req.header("sec-fetch-site") !== undefined) throw crossSite()`, ""),
  b("apps", "only the origin tells a page", "http.ts", ` || c.req.header("sec-fetch-site") !== undefined) throw`, ") throw"),
  b("apps", "only Sec-Fetch-Site tells a page", "http.ts", `if (c.req.header("origin") !== undefined || c.req.header("sec-fetch-site") !== undefined) throw`, `if (c.req.header("sec-fetch-site") !== undefined) throw`),
  b("apps", "pages get the token too", "sessions.ts", "(isApp(c) ? { token } : {})", "({ token })"),
  b("apps", "pages get the secret of a mailed code", "routes-email.ts", "...(isApp(c) && { request: browser })", "request: browser"),
  b("apps", "an app gets a cookie", "sessions.ts", "  if (!isApp(c)) setCookie(c, SESSION", "  setCookie(c, SESSION"),
  b("apps", "a bad token falls back on the cookie", "sessions.ts", "(isApp(c) ? asSecret(bearerOf(c)) : readSecret(c, SESSION))", "asSecret(bearerOf(c)) ?? readSecret(c, SESSION)"),
  b("apps", "the cookie wins over the token", "sessions.ts", "(isApp(c) ? asSecret(bearerOf(c)) : readSecret(c, SESSION))", "readSecret(c, SESSION) ?? asSecret(bearerOf(c))"),
  b("apps", "Basic counts as a token", "http.ts", "/^bearer(| .*)$/i", "/^(?:bearer|basic)(| .*)$/i"),
  b("apps", "a mailed code works in any app", "routes-email.ts", `isApp(c) ? asSecret(readFields(c, "request").request) : readCoder(c)`, `asSecret(readFields(c, "request?").request ?? undefined) ?? readCoder(c)`),
  b("apps", "signing out everywhere leaves a code", "routes-account.ts", `    await tx.deleteFrom("auth_token").where("user_id", "=", id).where("purpose", "=", "app_sign_in").execute()\n`, ""),
  b("apps", "an app's code passes for a link", "links.ts", `.where("purpose", "in", purpose ? [purpose] : Object.keys(HOURS))`, "", undefined, ["links.ts", "  if (!link?.email) throw", "  if (!link) throw"]),
  b("apps", "linking from an app needs no fresh sign-in", "routes-providers.ts", "  const current = await needFreshUser(c)\n  const row", "  const current = await needUser(c)\n  const row", undefined, ["routes-providers.ts", "needFreshUser, readFlow", "needFreshUser, needUser, readFlow"]),
  b("apps", "the browser links without the app", "routes-providers.ts", "    if (user_id) await linkTo", `    if (flow.purpose === "link" && code_challenge) {\n      const last = await db.selectFrom("auth_session").select("user_id").orderBy("created_at", "desc").orderBy("last_used_at", "desc").executeTakeFirst()\n      await db.transaction().execute((tx) => addIdentity(tx, name, person, last!.user_id))\n    }\n    if (user_id) await linkTo`),
  b("apps", "a careless app address is taken", "settings.ts", "    if (!whole) refuse", "    if (false) refuse"),
  b("apps", "a pattern is taken for an address", "settings.ts", "&& !/[?#*@\\\\]/.test(one) ", ""),
  b("apps", "a scheme that anyone could take", "settings.ts", "[a-z][a-z0-9+-]*\\.[a-z0-9+.-]*:", "[a-z][a-z0-9+.-]*:"),
  b("apps", "an app's address on the site itself", "settings.ts", "samePlace(one) === samePlace(url)", "false"),
  b("providers", "a visit that isn't there ends a page's own", "routes-providers.ts", `    if (!flow) throw new Failed("sign_in_expired")\n`, `    if (!flow) clearFlow(c, false)\n    if (!flow) throw new Failed("sign_in_expired")\n`),
  b("apps", "a visit that isn't there ends an app's own", "routes-providers.ts", `    if (!flow) throw new Failed("sign_in_expired")\n`, `    if (!flow) clearFlow(c, true)\n    if (!flow) throw new Failed("sign_in_expired")\n`),
  b("apps", "an app's address that isn't on the list may come from another site", "routes-providers.ts", `if (!toApp && !["same-origin"`, `if (!toApp && !asked?.includes(":") && !["same-origin"`),
  b("apps", "a code for linking signs in whoever has that provider's account", "routes-providers.ts", `needVerifier(fields.code_verifier), "app_sign_in")\n`, `needVerifier(fields.code_verifier), "app_sign_in").catch(async () => {\n    const linking = await readAppCode(fields.code, fields.code_verifier, "app_link")\n    return { ...linking, user_id: (await findIdentity(db, linking.provider!, { id: linking.provider_user_id! }))?.user_id ?? null }\n  })\n`),
  b("apps", "a visit for an app takes a page's place", "sessions.ts", `"__Host-auth_app_flow" : "auth_app_flow"`, `"__Host-auth_flow" : "auth_flow"`),
  b("apps", "an app goes to the provider itself", "routes-providers.ts", "  if (isApp(c)) throw badRequest() // The phone's browser goes here, not the app.\n", ""),
  b("trouble", "a sign-in fails when someone else writes", "db.ts", `sql === "begin" ? "begin immediate" : sql`, "sql", "sqlite"),
  b("sessions", "the hourly renewal brings a replaced token back", "sessions.ts", `.where("id", "=", session.id).where("token_hash", "=", session.token_hash).returningAll()`, `.where("id", "=", session.id).returningAll()`),
  b("reset", "deleting the account stops the mail", "links.ts", "user ? user.id : null", "userId", "postgres"),
  b("linking", "an account deleted while it links is a crash", "routes-providers.ts", "    const user = current && (await holdUser(tx, current))", "    const user = current?.user"),

  b("organizations", "anyone may look into any organization", "organizations.ts", `.where("auth_organization.id", "=", organizationId).where("auth_member.user_id", "=", current.user.id)`, `.where("auth_organization.id", "=", organizationId)`),
  b("organizations", "a stranger learns that it exists", "organizations.ts", "if (!organization) throw notFound()\n  if (rank", "if (!organization) throw notAllowed()\n  if (rank"),
  b("organizations", "members do what admins do", "organizations.ts", `rank(mine) < rank("admin") || touched`, "touched", undefined, ["organizations.ts", "  if (rank(organization.role) < needed) throw notAllowed()\n", ""]),
  b("organizations", "admins do what owners do", "organizations.ts", `rank(mine) < rank("admin") || touched.some((role) => rank(role) > rank(mine))`, `rank(mine) < rank("admin")`),
  b("organizations", "an admin takes an owner down", "organizations.ts", "needRank(mine, them.role, role)", "needRank(mine, role)"),
  b("organizations", "an admin takes an owner out", "organizations.ts", "needRank(mine, them.role) // Anyone", "needRank(mine) // Anyone"),
  b("organizations", "an admin makes itself an owner", "organizations.ts", "needRank(mine, them.role, role)", "needRank(mine, them.role)"),
  b("organizations", "members see the invitations", "routes-organizations.ts", `await needMember(c, idIn(c, "id"), "admin")`, `await needMember(c, idIn(c, "id"))`),
  b("organizations", "the last owner may delete the account", "routes-account.ts", "if (settings.organizations) await leaveAll(tx, user.id)", ""),
  b("organizations", "two owners leave at once", "organizations.ts", `tx.updateTable("auth_organization").set({ updated_at: now() }).where("id", "=", id).returningAll().executeTakeFirst()`, `tx.selectFrom("auth_organization").selectAll().where("id", "=", id).executeTakeFirst()`, "postgres"),
  b("organizations", "an organization outlives an account deleted at that moment", "routes-organizations.ts", "const user = await holdUser(tx, current)", "const user = current.user", "postgres"),
  b("organizations", "anyone who has the link gets in", "organizations.ts", "if (user.email !== found.email) throw", "if (false) throw"),
  b("organizations", "an address nobody proved gets in", "organizations.ts", "if (user.email_confirmed_at === null) throw", "if (false) throw"),
  b("organizations", "an invitation works twice", "organizations.ts", `.deleteFrom("auth_invitation").where("token_hash", "=", hashSecret(token)).where("expires_at", ">", now()).returningAll()`, `.selectFrom("auth_invitation").where("token_hash", "=", hashSecret(token)).where("expires_at", ">", now()).selectAll()`),
  b("organizations", "an invitation never expires", "organizations.ts", /\.where\("expires_at", ">", now\(\)\)/g, ""),
  b("organizations", "invitations are stored as they are", "routes-organizations.ts", "token_hash: hashSecret(token)", "token_hash: token", undefined, ["organizations.ts", `.where("token_hash", "=", hashSecret(token)).where("expires_at", ">", now())\n    .execute`, `.where("token_hash", "=", token).where("expires_at", ">", now())\n    .execute`]),
  b("organizations", "whoever is taken out left a way back", "organizations.ts", `  tx.deleteFrom("auth_invitation").where("organization_id", "=", organizationId).where("invited_by", "=", userId).execute()`, "  Promise.resolve([tx, organizationId, userId])"),
  b("organizations", "someone taken out a moment ago still invites", "organizations.ts", "    await holdUser(tx, current)\n    const organization = await holdOrganization(tx, organizationId)\n    const me = organization && (await findMember(tx, organizationId, current.user.id))", "    const me = await findMember(tx, organizationId, current.user.id)\n    await holdUser(tx, current)\n    const organization = (await holdOrganization(tx, organizationId))!", "postgres"),
  b("organizations", "an admin swaps an owner's invitation", "routes-organizations.ts", "if (waiting) needRank(mine, waiting.role)", ""),
  b("organizations", "an admin takes an owner's invitation back", "routes-organizations.ts", "    needRank(mine, gone.role)\n", ""),
  b("organizations", "an invitation of another organization can be taken back", "routes-organizations.ts", `.where("id", "=", invitationId).where("organization_id", "=", id)`, `.where("id", "=", invitationId)`),
  b("organizations", "the last owner may step down", "organizations.ts", `  if (them.role === "owner") await needOwner(tx, organizationId)\n}\n\nexport async function removeMember`, "}\n\nexport async function removeMember"),
  b("organizations", "the last owner may leave", "organizations.ts", `  if (them.role === "owner") await needOwner(tx, organizationId)\n}\n\n/** Before`, "}\n\n/** Before"),
  b("organizations", "an organization without an owner keeps everyone in", "organizations.ts", `if (left?.role === "owner") await needOwner`, "await needOwner"),
  b("organizations", "an owner's changes need no fresh sign-in", "organizations.ts", `if (touched.includes("owner")) mustBeFresh(current)`, ""),
  b("organizations", "an old sign-in takes out someone who just became an owner", "organizations.ts", "  freshFor(current, them.role)\n", "", "postgres", ["routes-organizations.ts", "  await change(current, id, (tx, mine) => removeMember(", `  const them = await db.selectFrom("auth_member").select("role").where("organization_id", "=", id).where("user_id", "=", userId).executeTakeFirst()\n  if (them) freshFor(current, them.role)\n  await change(current, id, (tx, mine) => removeMember(`]),
  b("organizations", "deleting it needs no fresh sign-in", "routes-organizations.ts", "  mustBeFresh(current)\n", ""),
  b("organizations", "a member is asked to sign in again first", "routes-organizations.ts", `const current = await needMember(c, id, "owner")\n  mustBeFresh(current)`, `mustBeFresh(await needMember(c, id))\n  const current = await needMember(c, id, "owner")`),
  b("organizations", "a role is looked at after what was typed", "routes-organizations.ts", `  const role = needRole(fields.role)\n`, `  const role = needRole(fields.role)\n  needEmail(fields.email)\n`),
  b("organizations", "someone taken out comes back with an invitation to their new address", "organizations.ts", "  if (user?.email) await", "  if (false) await"),
  b("organizations", "invitations sent from the account outlive a reset", "sessions.ts", "  if (settings.organizations) await endInvitationsBy(tx, userId)\n", ""),
  b("organizations", "an account that nobody proved sends invitations", "routes-organizations.ts", "  if (isUnproven(current.user)) {\n    // Accounts", "  if (false) {\n    // Accounts"),
  b("organizations", "each organization mails the same address again", "limits.ts", "`mail:invitation:${userId}:${email}`", "`mail:invitation:${userId}:${email}:${Math.random()}`"),
  b("organizations", "one network invites without end", "limits.ts", "  await count({ key: `invite_address:${network}`, most: 100, seconds: 24 * HOUR })\n", ""),
  b("linking", "a link to another email outlives a reset", "mail.ts", "(await holdUser(tx, current)).id", "current.user.id", "postgres"),
  b("organizations", "endless invitations", "limits.ts", "  await count({ key: `invite:${userId}`, most: 50, seconds: 24 * HOUR })\n", ""),
  b("organizations", "endless organizations", "routes-organizations.ts", "  await countOrganization(current.user.id)\n", ""),
  b("organizations", "organizations that nobody switched on", "routes-organizations.ts", "if (!settings.organizations) throw", "if (false) throw"),
  b("token", "a JWT that lives a day", "routes-token.ts", "exp: time + 300", "exp: time + 86400"),

  // What the last outside review got past the tests.
  b("gaps", "codes with two digits that count", "codes.ts", "randomInt(1e8)", "randomInt(100)"),
  b("gaps", "a link to a new email that is good for a week", "links.ts", "change_email: 1 }", "change_email: 168 }"),
  b("gaps", "no mail after an unlink", "routes-account.ts", "  mailNotice(user, `${nameOf(provider)} was unlinked from your account.`, \"reset\")\n", ""),
  b("gaps", "what broke, told to whoever asked", "http.ts", "message: \"Something went wrong. Try again.\"", "message: String(error)"),
  b("gaps", "an organization deleted with the role from before", "routes-organizations.ts", "    needRank(role, \"owner\")\n    await tx.deleteFrom(\"auth_organization\")", "    await tx.deleteFrom(\"auth_organization\")"),
]

const here = import.meta.dir
const kind = (process.env.AUTHISM_DATABASE ?? "sqlite") === "sqlite" ? "sqlite" : "postgres"
const chosen = BREAKS.filter((one) => (!one.onlyOn || one.onlyOn === kind) && (!process.argv[2] || one.flaw.includes(process.argv[2])))

async function runSuite(folder: string, tests: string[]) {
  const run = Bun.spawn(["bun", "run.ts", ...tests], {
    cwd: resolve(here, "../suite"), stdout: "pipe", stderr: "ignore",
    env: { ...process.env, AUTHISM_CMD: "bun src/server.ts", AUTHISM_DIR: folder, AUTHISM_AT_ONCE: "2", AUTHISM_ORGANIZATIONS: "on" },
  })
  const output = await new Response(run.stdout).text()
  await run.exited
  const failed = [...new Set([...output.matchAll(/^\(fail\) (.+?) \[/gm)].map((m) => m[1]!))]
  return { failed, passed: Number(/^(\d+) passed/m.exec(output)?.[1] ?? 0), output }
}

/** Without this, a broken machine would look like a very good suite. */
async function mustPass(when: string) {
  const { failed, passed, output } = await runSuite(here, [])
  if (failed.length || !passed) throw new Error(`The unbroken code fails ${when}, so nothing below means anything:\n${output}`)
}

/** The files as they are with this flaw. */
function broken({ flaw, file, from, to, also }: Break) {
  const files: Record<string, string> = {}
  for (const [name, find, put] of [[file, from, to] as const, ...(also ? [also] : [])]) {
    const before = files[name] ?? readFileSync(join(here, "src/auth", name), "utf8")
    files[name] = typeof find === "string" ? before.replace(find, () => put) : before.replace(find, put)
    if (files[name] === before) throw new Error(`"${flaw}" no longer matches ${name}: bring it up to date`)
  }
  return files
}

async function tryOne(one: Break): Promise<boolean> {
  const { tests, flaw } = one
  const root = mkdtempSync(join(tmpdir(), "authism-break-"))
  try {
    mkdirSync(join(root, "javascript"))
    cpSync(join(here, "src"), join(root, "javascript/src"), { recursive: true })
    symlinkSync(join(here, "node_modules"), join(root, "javascript/node_modules"))
    for (const shared of ["data", "schema", "demo"]) symlinkSync(resolve(here, "..", shared), join(root, shared))
    for (const [name, text] of Object.entries(broken(one))) writeFileSync(join(root, "javascript/src/auth", name), text)
    // Caught means a named test failed, while others show that the server still works.
    const { failed, passed } = await runSuite(join(root, "javascript"), tests.split(" "))
    const caught = failed.length > 0 && (passed > 0 || tests === "token")
    console.log(`${caught ? "caught" : "MISSED"}  ${flaw}${failed.length ? `  ←  ${failed.join(" | ")}` : ""}${passed ? "" : "  (nothing passed)"}`)
    return caught
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const stale = BREAKS.flatMap((one) => {
  try {
    broken(one)
    return []
  } catch (error) {
    return [(error as Error).message]
  }
})
if (stale.length) throw new Error(stale.join("\n"))
await mustPass("before")
const queue = [...chosen]
let caught = 0
await Promise.all(Array.from({ length: Math.max(2, Math.floor(availableParallelism() * 0.6)) }, async () => {
  for (let one = queue.shift(); one; one = queue.shift()) if (await tryOne(one)) caught++
}))
await mustPass("after")
console.log(`\n${kind}: ${caught} of ${chosen.length} flaws caught`)
process.exit(caught === chosen.length ? 0 : 1)
