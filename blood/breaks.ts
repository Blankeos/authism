// Breaks the code on purpose, one flaw at a time, and checks that the suite notices each.
// bun breaks.ts [part of a name]     AUTHISM_DATABASE picks the database, as for the suite.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

type Change = [file: string, from: string, to: string]
type Break = { tests: string; flaw: string; changes: Change[]; onlyOn?: "postgres" }
/** The test files that should notice, the flaw, and what to change where. */
const b = (tests: string, flaw: string, ...changes: Change[]): Break => ({ tests, flaw, changes })
const pg = (tests: string, flaw: string, ...changes: Change[]): Break => ({ tests, flaw, changes, onlyOn: "postgres" })

const BREAKS: Break[] = [
  b("requests", "any site may post", ["requests", "if !is_from_here(s, req) { fail No { why: .CrossSite } }", ""]),
  b("requests", "the origin may only start like ours", ["requests", "if origin != s.url {", "if !origin.starts_with(s.url) {"]),
  b("requests", "same-site counts as our own", ["requests", `site != "same-origin" &&`, `site != "same-origin" && site != "same-site" &&`]),
  b("requests", "any content type is read", ["requests", `!= "application/json"`, `== "nothing"`]),
  b("requests", "no limit on the body", ["requests", "raw.len() > MOST", "false"]),
  b("requests", "NUL characters get through", ["requests", `if text.contains("\\0") { fail No { why: .InvalidRequest } }`, ""]),
  b("requests", "answers may be cached", ["auth", `with_header("Cache-Control", "no-store")`, `with_header("Cache-Control", "private")`]),
  b("limits settings", "the first X-Forwarded-For value is believed", ["limits", "hops[hops.len() - s.trusted_proxies]", "hops[0]"]),
  b("limits settings", "X-Forwarded-For is believed without a proxy", ["limits", "if s.trusted_proxies > 0 {", "if true {"], ["limits", "hops[hops.len() - s.trusted_proxies]", "hops[0]"]),
  b("limits", "every IPv6 address counts alone", ["limits", "lo: 0 }", "lo: ip.lo }"]),
  b("limits", "IPv4 inside IPv6 is someone else", ["limits", "v6.lo >> 32 == 0xffff", "false"]),

  b("sign-up", "tokens are stored as they are", ["secrets", "{ std.enc.hex_str(sha256(secret)) }", "{ secret.clone() }"]),
  b("sign-up", "a weak password hash", ["secrets", "19_456 * 1024", "4_096 * 1024"]),
  b("sign-in", "an unknown address answers at once", ["secrets", "let _ = turns.with_permit(1, || check_now(password, nobody))", ""]),
  b("sign-in", "hashes with old settings stay", ["accounts", "if Passwords.is_outdated(checked)", "if false"]),
  b("sign-in", "a second sign-in loses to a new hash", ["accounts", "if tried is .Changed {", "if false {"]),
  b("sign-up", "short passwords", ["secrets", "length < 8", "length < 6"]),
  b("sign-up", "length counted in bytes", ["secrets", "length < 8", "password.len() < 8"]),
  b("sign-up", "no list of common passwords", ["secrets", " || Passwords.is_common(lower)", ""]),
  b("sign-up", "your email as your password", ["secrets", "lower == email || lower == name ||", ""]),
  b("sign-up", "Unicode lower case for emails", ["words", "std.text.ascii_lower_str(typed.trim())", "std.text.lower(typed.trim())"]),
  b("sign-up", "a link never expires", ["links", " AND expires_at > ${now()}\".query_opt", "\".query_opt"], ["links", " AND expires_at > ${now()} RETURNING email", " RETURNING email"]),
  b("sign-up", "a link works for any purpose", ["links", "if link.purpose != p.name()", "if false"], ["links", " AND purpose = ${purpose.name()}", ""]),
  b("sign-up reset", "a link works twice", ["links", `"DELETE FROM auth_token WHERE token_hash = \${hash_secret(token)} AND purpose = \${purpose.name()} AND expires_at > \${now()} RETURNING email"`, `"SELECT email FROM auth_token WHERE token_hash = \${hash_secret(token)}"`],
    ["accounts", `let _ = sql"DELETE FROM auth_token WHERE purpose = 'sign_up' AND email = \${link.email}".exec()?`, ""], ["sessions", `let _ = sql"DELETE FROM auth_token WHERE user_id = \${user.id}".exec()?`, ""]),
  b("sign-up", "sign-up says when an address is known", ["accounts", "Later.put(.SignUp { email })", "if user_by_email(email)? is .Some(_) { fail No { why: .EmailTaken } }\n        Later.put(.SignUp { email })"]),
  b("sign-up", "a known address gets no word", ["links", "if user.email_confirmed_at is .Some(_) { send(s, email, already_mail(s))? }", "if user.email_confirmed_at is .Some(_) { }"]),
  b("sign-up", "the answer waits for the mail", ["links", "        if jobs.try_send(move job) is", "        std.sys.Clock.sleep(std.time.Duration { ns: 1_200_000_000 })\n        if jobs.try_send(move job) is"]),

  b("sign-in", "a planted session is adopted", ["sessions", "let token = new_secret()", "let token = v.session.clone() ?? new_secret()"]),
  b("sign-in", "the old session stays", ["sessions", "    end_this(v)?\n    cookies.set_session", "    cookies.set_session"]),
  b("sessions", "signing out only clears the cookie", ["accounts", "    end_this(v)?\n    cookies.clear_session", "    cookies.clear_session"]),
  b("sessions", "sessions never expire", ["sessions", "WHERE token_hash = $hash AND expires_at > $time", "WHERE token_hash = $hash"]),
  b("sessions", "sessions slide past 30 days", ["sessions", "std.num.min(time + IDLE, session.created_at + LONGEST)", "time + IDLE"]),
  b("sessions", "sessions don't slide", ["sessions", "if session.last_used_at <= time - HOUR", "if false"]),
  b("sessions", "you can end anyone's session", ["accounts", "WHERE id = $id AND user_id = ${user.id}\"", "WHERE id = $id\""]),
  b("settings", "the cookie has a plain name on https", ["requests", `if s.https { "__Host-auth_session" } else { "auth_session" }`, `if s.https { "auth_session" } else { "auth_session" }`]),
  b("sign-up settings", "pages can read the cookie", ["requests", "secure: s.https,", "secure: s.https, http_only: false,"]),
  b("account", "big changes need no fresh sign-in", ["sessions", "if who.session.created_at <= now() - FRESH", "if false"]),
  b("account", "using a session makes it fresh", ["sessions", "if who.session.created_at <= now() - FRESH", "if who.session.last_used_at <= now() - FRESH"]),

  b("reset account", "a reset leaves sessions alone", ["sessions", `let _ = sql"DELETE FROM auth_session WHERE user_id = \${user.id} AND id <> $keep".exec()?`, ""]),
  b("reset account", "a reset leaves other links alone", ["sessions", `let _ = sql"DELETE FROM auth_token WHERE user_id = \${user.id}".exec()?`, ""]),
  b("reset", "the old password slips in during a reset", ["accounts", "WHERE id = ${user.id} AND password_hash = $checked", "WHERE id = ${user.id}"]),
  b("reset", "a reset link opens an address that moved", ["accounts", "WHERE id = $id AND email = ${link.email} RETURNING", "WHERE id = $id RETURNING"]),
  b("reset", "an ended session can still make changes", ["sessions", "if alive is .Some(_) { held } else { .None }", "held"]),
  b("reset", "nobody hears what is still linked", ["mail", "if names.is_empty()", "if true"]),
  b("account", "anyone may finish an email change", ["accounts", "if link.user_id != .Some(who.user.id.clone())", "if false"]),
  b("account", "the notice goes to the new address", ["accounts", "notify(old,", "notify(user,"]),
  b("account", "a taken address crashes", ["accounts", "sql.Error.UniqueViolation => fail No { why: .EmailTaken }", "sql.Error.UniqueViolation => fail sql.Error.Internal"]),

  b("providers", "a matching email lets people in", ["providers", "    let .Some(user) = created else { fail Lost { why: .AccountExists } }", "    if created is .None { created = user_by_email(email)? }\n    let .Some(user) = created else { fail Lost { why: .AccountExists } }"]),
  b("providers", "email_verified is ignored", ["providers", `if is_true(claims, "email_verified")`, "if true"]),
  b("providers", "the issuer is ignored", ["providers", `if !issuers.contains(text_in(claims, "iss") ?? "")`, "if false"]),
  b("providers", "the audience is ignored", ["providers", "if !is_for(claims, p.client_id)", "if false"]),
  b("providers", "one of many audiences is enough", ["providers", "if aud.len() != 1 { return false }", ""]),
  b("providers", "an old ID token is fine", ["providers", "ends <= time - 60", "false"]),
  b("providers", "the nonce is ignored", ["providers", `if text_in(claims, "nonce") != .Some(nonce.clone())`, "if false"]),
  b("providers", "an unverified list entry is fine", ["providers", ` && is_true(entry, "verified")`, ""]),
  b("providers", "a second address is fine", ["providers", `is_true(entry, "primary") && `, ""]),
  b("providers", "no PKCE", ["providers", `    add(mut query, "code_challenge", std.enc.base64_str(sha256(verifier), .UrlNoPad))\n`, ""]),
  b("providers", "another browser may finish", ["providers", "AND browser_hash = ${hash_secret(browser)}", ""], ["providers", "let .Some(browser) = v.flow else { return .None }", ""]),
  b("providers", "a visit never expires", ["providers", " AND expires_at > ${now()} RETURNING verifier", " RETURNING verifier"]),
  b("providers", "one provider's visit ends at the other", ["providers", "AND provider = ${p.id} AND expires_at", "AND expires_at"]),
  b("providers", "coming back may leave the app", ["providers", "if !is_path_here(return_to)", "if false"]),
  b("providers", "// may follow", ["words", "path.len() > 1 && path.byte(1) == '/'", "false"]),
  b("providers", "the id alone names a person", ["providers", "WHERE provider = ${p.id} AND provider_user_id", "WHERE provider_user_id"]),
  b("providers", "a link ends in whoever is signed in", ["providers", "if who.user.id != user_id { fail Lost { why: .Expired } }", "user_id = who.user.id.clone()"], ["providers", "person: Person, user_id: str, mut cookies", "person: Person, move user_id: str, mut cookies"], ["providers", "person, user_id, mut cookies", "person, user_id.clone(), mut cookies"]),
  b("providers", "someone else's identity looks linked", ["providers", "if owner != user_id { fail Lost { why: .AlreadyLinked } }", ""]),
  b("providers", "the last way in can go", ["providers", "if ways == 0", "if false"]),
  b("providers", "unlinking leaves the others signed in", ["providers", "end_everything(user, who.session.id)?", ""]),
  b("account", "linking needs no fresh sign-in", ["providers", ".Some(need_fresh_user(s, v, mut cookies)?.user.id)", ".Some(need_user(s, v, mut cookies)?.user.id)"]),
  b("providers", "redirects are followed with the secret", ["../native/authism.c", "CURLOPT_FOLLOWLOCATION, 0L", "CURLOPT_FOLLOWLOCATION, 1L"]),
  pg("providers", "an identity removed a moment ago still opens", ["providers", "if owner_of(p, person)? != .Some(owner)", "if false"]),
  pg("providers reset", "changes don't wait for each other", ["sessions", "UPDATE auth_user SET updated_at = $time WHERE id = ${who.user.id} RETURNING *", "SELECT * FROM auth_user WHERE id = ${who.user.id} AND $time > 0"]),
  pg("sign-up", "two sign-up links wait for each other forever", ["accounts", "            let user = create_user(link.email, name, hash, true)?\n            use_link(token, .SignUp)?", "            use_link(token, .SignUp)?\n            let user = create_user(link.email, name, hash, true)?"]),

  b("limits", "guesses are not counted", ["limits", "if row.count > most", "if false"], ["limits", "AND count >= $most AND", "AND count >= 1000 * $most AND"]),
  b("limits", "limits never end", ["limits", "WHEN auth_limit.resets_at <= $time", "WHEN 1 = 0 AND auth_limit.resets_at <= $time"], ["limits", "AND count >= $most AND resets_at > $time", "AND count >= $most AND $time > 0"]),
  b("limits", "no limit per account from everywhere", ["limits", `    if email is .Some(who) { count("sign_in_email:$who", 100, DAY)? }\n`, ""]),
  b("limits", "the owner signing in hands out new guesses", ["accounts", "forgive_sign_in(v.network(), who)?\n            start", "forgive_reset(v.network(), who)?\n            start"]),
  b("limits", "a reset leaves the account paused", ["accounts", "forgive_reset(v.network(), user.email)?", ""]),
  b("limits", "a blocked address still writes a row per email", ["limits", "if full is .Some(row) {", "if full is .Some(row) && row.resets_at < 0 {"]),
  b("limits", "sign-up mails use up the resets", ["limits", "mail:${purpose.name()}:$email", "mail:$email"]),

  b("unconfirmed", "an unproven address counts as proven", ["accounts", "create_user(email, name, hash, false)", "create_user(email, name, hash, true)"]),
  b("unconfirmed", "an unproven account signs in", ["accounts", "if s.must_confirm() && same.email_confirmed_at is .None", "if false"]),
  b("unconfirmed", "a linked provider skips the confirming", ["providers", "if s.must_confirm() && user.email_confirmed_at is .None", "if false"]),
  b("unconfirmed", "an old session renews itself for ever", ["accounts", "if s.must_confirm() && who.user.email_confirmed_at is .None", "if false"]),
  b("unconfirmed", "a squatter's Google outlives the proof", ["accounts", `let _ = sql"DELETE FROM auth_identity WHERE user_id = $id".exec()?`, ""]),
  b("unconfirmed", "a squatter kills the owner's links", ["sessions", " AND purpose <> 'reset_password'", ""]),
  b("unconfirmed", "strangers get notices", ["links", "if user.email_confirmed_at is .Some(_) { Later.put(.Notice", "if true { Later.put(.Notice"]),
  b("settings", "missing mail turns confirmation off", ["settings", `setting("AUTH_CONFIRM_EMAIL") ?? "on"`, `setting("AUTH_CONFIRM_EMAIL") ?? (if setting("SMTP_HOST") is .Some(_) { "on" } else { "off" })`]),
  b("settings", "plain http in production", ["settings", "if !https && !is_this_machine(read.host)", "if false"]),
  b("settings", "a pretend provider anywhere", ["settings", "if !is_this_machine(read_url(name, value)?.host)", "if false"]),
  b("sign-in", "a password in the log", ["accounts", "    // An address in a bad form is nobody's.\n", "    std.sys.Stdio.eprintln(password)\n"], ["accounts", "pub fn sign_in(s: Settings, v: Visit, mut cookies: Cookies) -> http.Response needs {", "pub fn sign_in(s: Settings, v: Visit, mut cookies: Cookies) -> http.Response needs { std.sys.Stdio,"], ["auth", "priv fn route(s: Settings, v: Visit, mut cookies: Cookies) -> http.Response needs {", "priv fn route(s: Settings, v: Visit, mut cookies: Cookies) -> http.Response needs { std.sys.Stdio,"]),
  b("token", "a JWT that lives a day", ["tokens", "exp: time + 5 * MINUTE", "exp: time + DAY"]),
  b("token", "a JWT signed with another key", ["tokens", "let _ = Native.sign(mut signature, mut len, text, secret)", "let _ = Native.sign(mut signature, mut len, claims.sub, secret)"]),
]

const here = import.meta.dir
const kind = (process.env.AUTHISM_DATABASE ?? "sqlite") === "sqlite" ? "sqlite" : "postgres"
const chosen = BREAKS.filter((one) => (!one.onlyOn || one.onlyOn === kind) && (!process.argv[2] || one.flaw.includes(process.argv[2])))

async function run(command: string[], cwd: string, env: Record<string, string> = {}) {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { output: out + err, code }
}

async function build(folder: string, program: string) {
  const { output, code } = await run([process.env.BLOOD ?? "blood", "build", "authism.main", "--dev", "-o", program], folder)
  if (code) throw new Error(output)
}

async function runSuite(program: string, tests: string[]) {
  const { output } = await run(["bun", "run.ts", ...tests], resolve(here, "../suite"), { AUTHISM_CMD: program, AUTHISM_DIR: here, AUTHISM_AT_ONCE: "2" })
  const failed = [...new Set([...output.matchAll(/^\(fail\) (.+?) \[/gm)].map((m) => m[1]!))]
  return { failed, passed: Number(/^(\d+) passed/m.exec(output)?.[1] ?? 0), output }
}

/** The files as they are with this flaw. */
function broken({ flaw, changes }: Break) {
  const files: Record<string, string> = {}
  for (const [name, from, to] of changes) {
    const path = name.includes("/") ? name.replace("../", "") : `src/${name}.blood`
    const before = files[path] ?? readFileSync(join(here, path), "utf8")
    files[path] = before.replaceAll(from, () => to)
    if (files[path] === before) throw new Error(`"${flaw}" no longer matches ${path}: bring it up to date`)
  }
  return files
}

async function tryOne(one: Break | null): Promise<boolean> {
  const root = mkdtempSync(join(tmpdir(), "authism-break-"))
  try {
    mkdirSync(join(root, "blood"))
    for (const part of ["src", "native", "package.blood", "package.lock"]) cpSync(join(here, part), join(root, "blood", part), { recursive: true })
    for (const shared of ["data", "example"]) symlinkSync(resolve(here, "..", shared), join(root, shared))
    if (one) for (const [path, text] of Object.entries(broken(one))) writeFileSync(join(root, "blood", path), text)
    const program = join(root, "authism")
    await build(join(root, "blood"), program)
    const { failed, passed, output } = await runSuite(program, one ? one.tests.split(" ") : [])
    if (!one) {
      // Without this, a broken machine would look like a very good suite.
      if (failed.length || !passed) throw new Error(`The unbroken code fails, so nothing here means anything:\n${output}`)
      return true
    }
    // Caught means a named test failed, while others show that the server still works.
    const caught = failed.length > 0 && (passed > 0 || one.tests === "token")
    console.log(`${caught ? "caught" : "MISSED"}  ${one.flaw}${failed.length ? `  ←  ${failed.join(" | ")}` : ""}${passed ? "" : "  (nothing passed)"}`)
    return caught
  } catch (error) {
    if (!one) throw error
    console.log(`FAILED  ${one.flaw}: ${(error as Error).message.slice(0, 1500)}`)
    return false
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

for (const one of BREAKS) broken(one)
await tryOne(null)
const queue = [...chosen]
let caught = 0
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let one = queue.shift(); one; one = queue.shift()) if (await tryOne(one)) caught++
}))
await tryOne(null)
console.log(`\n${kind}: ${caught} of ${chosen.length} flaws caught`)
process.exit(caught === chosen.length ? 0 : 1)
