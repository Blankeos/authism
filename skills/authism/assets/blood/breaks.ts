// Breaks the code on purpose, one flaw at a time, and checks that the suite notices each.
// bun breaks.ts [part of a name]     AUTHISM_DATABASE picks the database, as for the suite.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

type Change = [file: string, from: string | RegExp, to: string]
type Break = { tests: string; flaw: string; changes: Change[]; onlyOn?: "postgres" }
/** The test files that should notice, the flaw, and what to change where. */
const b = (tests: string, flaw: string, ...changes: Change[]): Break => ({ tests, flaw, changes })
const pg = (tests: string, flaw: string, ...changes: Change[]): Break => ({ tests, flaw, changes, onlyOn: "postgres" })

const BREAKS: Break[] = [
  b("requests", "any site may post", ["requests", "if !is_from_here(s, req) { fail No { why: .CrossSite } }", ""]),
  b("requests", "the origin may only start like ours", ["requests", "(origin ?? s.url) == s.url", "(origin ?? s.url).starts_with(s.url)"]),
  b("requests", "same-site counts as our own", ["requests", `said != "same-origin" &&`, `said != "same-origin" && said != "same-site" &&`]),
  b("requests", "any content type is read", ["requests", `!= "application/json"`, `== "nothing"`]),
  b("requests", "no limit on the body", ["requests", "raw.len() > MOST", "false"]),
  b("requests", "NUL characters get through", ["requests", `if text.contains("\\0") { fail No { why: .InvalidRequest } }`, ""]),
  b("requests", "answers may be cached", ["auth", `with_header("Cache-Control", "no-store")`, `with_header("Cache-Control", "private")`]),
  b("limits settings", "the first X-Forwarded-For value is believed", ["limits", "hops[hops.len() - s.trusted_proxies]", "hops[0]"]),
  b("limits settings", "X-Forwarded-For is believed without a proxy", ["limits", "if s.trusted_proxies > 0 {", "if true {"], ["limits", "hops[hops.len() - s.trusted_proxies]", "hops[0]"]),
  b("limits", "every IPv6 address counts alone", ["limits", '":")}::/64"', '":")}::${ip.lo}"']),
  b("limits", "IPv4 inside IPv6 is someone else", ["limits", "v6.lo >> 32 == 0xffff", "false"]),

  b("sign-up", "tokens are stored as they are", ["secrets", "{ std.enc.hex_str(sha256(secret)) }", "{ secret.clone() }"]),
  b("sign-up", "a weak password hash", ["secrets", "19_456 * 1024", "4_096 * 1024"]),
  b("everywhere", "an unknown address answers at once", ["secrets", "let _ = turns.with_permit(1, || check_now(password, nobody))", ""]),
  b("sign-in", "hashes with old settings stay", ["accounts", "if Passwords.is_outdated(checked)", "if false"]),
  b("sign-in", "a second sign-in loses to a new hash", ["accounts", "if tried is .Changed {", "if false {"]),
  b("sign-up", "short passwords", ["secrets", "length < 8", "length < 6"]),
  b("sign-up", "length counted in bytes", ["secrets", "length < 8", "password.len() < 8"]),
  b("sign-up", "no list of common passwords", ["secrets", " || Passwords.is_common(lower)", ""]),
  b("sign-up", "your email as your password", ["secrets", "lower == email || lower == name ||", ""]),
  b("sign-up", "Unicode lower case for emails", ["words", "std.text.ascii_lower_str(typed.trim())", "std.text.lower(typed.trim())"]),
  b("sign-up", "a link never expires", ["links", " AND expires_at > ${now()}\n        AND purpose IN", "\n        AND purpose IN"], ["links", " AND expires_at > ${now()} RETURNING email", " RETURNING email"]),
  b("sign-up", "a link works for any purpose", ["links", "if link.purpose != p.name()", "if false"], ["links", " AND purpose = ${purpose.name()}", ""]),
  b("sign-up reset", "a link works twice", ["links", `"DELETE FROM auth_token WHERE token_hash = \${hash_secret(token)} AND purpose = \${purpose.name()} AND expires_at > \${now()} RETURNING email"`, `"SELECT email FROM auth_token WHERE token_hash = \${hash_secret(token)}"`],
    ["accounts", `let _ = sql"DELETE FROM auth_token WHERE purpose = 'sign_up' AND email = \${link.email}".exec()?`, ""], ["accounts", `let _ = sql"DELETE FROM auth_token WHERE email = \${link.email} AND (user_id = $id OR purpose = 'sign_in')".exec()?`, ""]),
  b("sign-up", "sign-up says when an address is known", ["accounts", "Later.put(.SignUp { email })", "if user_by_email(email)? is .Some(_) { fail No { why: .EmailTaken } }\n        Later.put(.SignUp { email })"]),
  b("sign-up", "a known address gets no word", ["links", "{ send(s, email, already_mail(s))? }", "{ }"]),
  b("sign-up", "the answer waits for the mail", ["links", "        if jobs.try_send(move job) is", "        std.sys.Clock.sleep(std.time.Duration { ns: 1_200_000_000 })\n        if jobs.try_send(move job) is"]),

  b("sign-in", "a planted session is adopted", ["sessions", "let token = new_secret()\n    let hash", "let token = v.session.clone() ?? new_secret()\n    let hash"]),
  b("sign-in", "the old session stays", ["sessions", '    logged("An old session was not ended", try end_this(v))\n', ""]),
  b("everywhere", "signing out only clears the cookie", ["accounts", "sql\"DELETE FROM auth_session WHERE id = ${session.id}\".exec()?", "0"]),
  b("sessions", "sessions never expire", ["sessions", "WHERE token_hash = $hash AND expires_at > $time", "WHERE token_hash = $hash"]),
  b("sessions", "sessions slide past 30 days", ["sessions", "std.num.min(time + IDLE, session.created_at + LONGEST)", "time + IDLE"]),
  b("sessions", "sessions don't slide", ["sessions", "if session.last_used_at <= time - HOUR", "if false"]),
  b("sessions", "you can end anyone's session", ["accounts", "WHERE id = $id AND user_id = ${user.id}\"", "WHERE id = $id\""]),
  b("settings", "the cookie has a plain name on https", ["requests", `cookie_name(s, "auth_session")`, `"auth_session"`]),
  b("sign-up settings", "pages can read the cookie", ["requests", "secure: s.https,", "secure: s.https, http_only: false,"]),
  b("account", "big changes need no fresh sign-in", ["sessions", "if who.session.created_at <= now() - FRESH", "if false"]),
  b("account", "using a session makes it fresh", ["sessions", "if who.session.created_at <= now() - FRESH", "if who.session.last_used_at <= now() - FRESH"]),

  b("reset account", "a reset leaves sessions alone", ["sessions", `let _ = sql"DELETE FROM auth_session WHERE user_id = $user_id AND id <> $keep".exec()?`, ""]),
  b("reset account", "a reset leaves other links alone", ["accounts", `let _ = sql"DELETE FROM auth_token WHERE email = \${link.email} AND (user_id = $id OR purpose = 'sign_in')".exec()?`, ""]),
  b("reset account", "links to another address outlive a new password", ["sessions", `let _ = sql"DELETE FROM auth_token WHERE user_id = $user_id AND purpose <> 'reset_password'".exec()?`, ""]),
  b("reset", "the old password slips in during a reset", ["accounts", " AND provider = $PASSWORD AND password_hash = $checked", " AND provider = $PASSWORD"]),
  b("reset", "a reset link opens an address that moved", ["accounts", "WHERE email = ${link.email} AND (id = $made_for OR from_mail = 0)", "WHERE id = $made_for"], ["links", `WHERE email = \${link.email} AND (id = \${link.user_id ?? ""} OR from_mail = 0)`, `WHERE id = \${link.user_id ?? ""}`]),
  b("linking unconfirmed", "a reset link opens only the account it was made for", ["accounts", "(id = $made_for OR from_mail = 0)", "id = $made_for"]),
  b("linking unconfirmed reset", "a reset link opens whoever has the address", ["accounts", "(id = $made_for OR from_mail = 0)", "(id = $made_for OR 1 = 1)"], ["links", `AND (id = \${link.user_id ?? ""} OR from_mail = 0)`, "AND 1 = 1"]),
  b("linking unconfirmed reset", "a reset ends the links to an address they left", ["accounts", "WHERE email = ${link.email} AND (user_id = $id OR purpose = 'sign_in')", "WHERE user_id = $id"]),
  b("linking unconfirmed", "deleting the account kills its reset links", ["accounts", `let _ = sql"DELETE FROM auth_user WHERE id = \${user.id}".exec()?`, `let _ = sql"DELETE FROM auth_token WHERE user_id = \${user.id}".exec()?\n            let _ = sql"DELETE FROM auth_user WHERE id = \${user.id}".exec()?`]),
  b("reset", "a reset signs out whoever is here", ["auth", "finish_reset(s, v, cookies)?,", "{ let out = finish_reset(s, v, cookies)?; cookies.clear_session(s); out },"]),
  b("reset", "an ended session can still make changes", ["sessions", "let (.Some(user), .Some(session)) = (held, alive) else { return .None }", "let .Some(user) = held else { return .None }\n    let session = alive ?? who.session.clone()"]),
  b("reset", "nobody hears what is still linked", ["mail", "with a link from this inbox$unlinked.${still(s, others)}", "with a link from this inbox$unlinked."]),
  b("account", "anyone may finish an email change", ["accounts", "if link.user_id != .Some(who.user.id.clone())", "if false"]),
  b("account", "the notice goes to the new address", ["accounts", "notify(old,", "notify(user,"]),
  b("account", "a taken address crashes", ["accounts", "sql.Error.UniqueViolation => fail No { why: .EmailTaken }", "sql.Error.UniqueViolation => fail sql.Error.Internal"]),

  b("providers linking", "any email links by itself", ["exchange", "email: if sure { email.clone() } else { .None }", "email: email.clone()"]),
  b("providers linking", "one doubt is not enough", ["exchange", "let sure = !checks.is_empty()\n    for check in checks { if !holds(all, check) { sure = false } }", "let sure = false\n    for check in checks { if holds(all, check) { sure = true } }"]),
  b("providers linking", "every reason is needed", ["exchange", "for one in items(any) { if holds(told, one) { return true } }\n        return false", "for one in items(any) { if !holds(told, one) { return false } }\n        return true"]),
  b("providers linking", "a word counts as true", ["exchange", "return items(wanted).contains(value)", `for one in items(wanted) { if one == value || value.as_str() == .Some(one.encode()) { return true } }\n        return false`]),
  b("linking", "gmail.com anywhere at the end", ["exchange", "ends_with(end)", `ends_with(std.text.replace(end, "@", ""))`]),
  b("linking", "linking can't be turned off", ["providers", "if s.link_by_email {", "if true {"]),
  b("linking", "matching emails never link", ["providers", "if s.link_by_email {", "if false {"]),
  b("linking", "what was unlinked links itself again", ["providers", `let _ = sql"UPDATE auth_user SET auto_link = 0 WHERE id = \${user.id}".exec()?`, ""]),
  b("linking", "an account that says no is linked", ["providers", " AND auto_link = 1 RETURNING", " RETURNING"]),
  b("unconfirmed", "Google opens an account nobody proved", ["providers", " AND email_confirmed_at IS NOT NULL AND auto_link = 1", ""]),
  b("linking", "nobody is told about a link", ["providers", "notify(user, .Joined { provider: p.id.clone(), others })", "let _ = (user, others)"]),
  b("linking", "nobody hears who else is linked", ["mail", "because it has the same email.${still(s, others)}", "because it has the same email."]),
  b("linking", "an address nobody proved is kept", ["providers", "VALUES ($id, ${person.email}, $proven,", "VALUES ($id, ${if person.email is .Some(_) { person.email.clone() } else { person.claimed.clone() }}, $proven,"]),
  b("linking", "nobody hears why they got a second account", ["providers", "if user_by_email(email)? is .Some(_) { fail Lost { why: .AccountExists } }", ""]),
  b("linking", "a password without an email", ["accounts", "let .Some(email) = who.user.email else { fail No { why: .NoEmail } }", `let email = who.user.email ?? ""`]),
  b("linking", "an earlier holder's provider outlives the reset", ["accounts", "if user.from_mail == 0 {", "if false {"]),
  b("linking codes", "a first proof lets them link themselves again", ["ways", "CASE WHEN $lost = 1 THEN 0 ELSE auto_link END", "CASE WHEN $lost = 1 THEN auto_link ELSE auto_link END"]),
  b("linking", "a reset forgets what was unlinked", ["accounts", "UPDATE auth_user SET updated_at = ${now()}\n", "UPDATE auth_user SET auto_link = 1, updated_at = ${now()}\n"]),
  b("linking reset", "every reset unlinks everything", ["accounts", "if user.from_mail == 0 {", "if true {"]),
  b("linking", "nobody hears what a reset unlinked", ["mail", `", and \${named(s, gone, "the old password")} unlinked"`, `""`]),
  b("linking", "a new email forgets what was unlinked", ["accounts", "SET email = ${link.email},", "SET auto_link = 1, email = ${link.email},"]),
  b("linking", "adding an email leaves the account up for grabs", ["accounts", ", from_mail = 1 WHERE", " WHERE"]),
  b("linking", "a link ends in whoever is signed in", ["providers", "if who.user.id != user_id { fail Lost { why: .Expired } }", "user_id = who.user.id.clone()"], ["providers", "person: Person, user_id: str, mut cookies", "person: Person, move user_id: str, mut cookies"], ["providers", "person, user_id, mut cookies", "person, user_id.clone(), mut cookies"]),
  b("linking", "someone else's identity looks linked", ["providers", "owner_of(provider, id)? == .Some(user.id.clone())", "owner_of(provider, id)? is .Some(_)"]),
  b("linking", "anyone's own GitLab is as good as gitlab.com", ["../native/providers.json", `"gitlab.com"\n        ]`, `"gitlab.com", "git.example.com"\n        ]`]),
  b("linking", "Google is sure of every address", ["../native/providers.json", `"ends": "@gmail.com"`, `"ends": "@"`]),
  b("linking", "unlinking leaves the others signed in", ["providers", "end_everything(s, user.id, who.session.id)?", ""]),
  pg("linking", "the slower of two first visits is sent away", ["providers", "if why != .AccountExists || owner_of(p.id, person.id)? is .None {", "if true {"]),
  pg("linking", "an identity removed a moment ago still opens", ["providers", "if owner_of(p.id, person.id)? != .Some(owner.clone())", "if false"]),

  b("providers", "the issuer is ignored", ["exchange", "if fill(issuer, told, false)? == from", "if true"]),
  b("providers", "another Microsoft tenant comes in", ["exchange", "if look_text(told, claim) != .Some(given)", "if false"]),
  b("providers", "the audience is ignored", ["exchange", "if !is_for(claims, p.client_id)", "if false"]),
  b("providers", "one of many audiences is enough", ["exchange", "if aud.len() != 1 { return false }", ""]),
  b("providers", "an old ID token is fine", ["exchange", `(look_time(claims, "exp") ?? 0) <= time - 60`, "false"]),
  b("providers", "the nonce is ignored", ["exchange", `look_text(claims, "nonce") != .Some(nonce.clone())`, "false"]),
  b("providers", "a missing id becomes a word", ["exchange", `look_text(told, path) ?? ""`, `look_text(told, path) ?? "undefined"`]),
  b("providers", "ids run into each other", ["exchange", "if paths.len() > 1 { as_part(part) } else { part }", "part"]),
  b("providers", "two people in one sign-in", ["exchange", `if look(all, "claims.sub") != .Some(sub)`, "if false"]),
  b("providers", "anyone's discovery document", ["exchange", `if look_text(found, "issuer") != .Some(issuer)`, "if false"]),
  b("providers", "discovery may name any address", ["exchange", "if !is_safe_address(address, !s.https)", "if address.is_empty()"]),
  b("providers", "a picture may be a script", ["words", `if url.scheme != "https" || url.host.is_empty() || !url.userinfo.is_empty() { return .None }`, ""], ["words", "let .Ok(url) = (try std.url.parse(given)) else { return .None }\n", ""], ["words", ".Some(url.text.clone())", ".Some(given.clone())"]),
  b("providers", "half an address is a picture", ["exchange", `(try fill(picture, all, true)).ok() ?? ""`, `(try fill(picture, all, true)).ok() ?? "https://cdn.example.com/half"`]),
  b("providers", "a token in the log", ["exchange", `fail Broken { what: "it did not answer in JSON" }`, "fail Broken { what: std.text.from_utf8_lossy(body) }"]),
  b("providers", "any provider may post back", ["auth", `p.flag("form_post") && path`, "path"]),
  b("providers", "Apple's email lands in the address", ["providers", `= ["state", "code", "error"]`, `= ["state", "code", "error", "user"]`]),
  b("providers", "no PKCE", ["providers", `        add(mut query, "code_challenge", challenge_of(verifier))\n`, ""]),
  b("providers", "another browser may finish", ["providers", "AND browser_hash IN ($for_page, $for_app)", "AND ($for_page = '' OR $for_app = '' OR 1 = 1)"]),
  b("providers", "a visit never expires", ["providers", " AND expires_at > ${now()} RETURNING purpose, verifier", " RETURNING purpose, verifier"]),
  b("providers", "one provider's visit ends at the other", ["providers", "AND provider = ${p.id} AND expires_at", "AND expires_at"]),
  b("providers", "a visit works twice", ["providers", `sql"DELETE FROM auth_flow WHERE`, `sql"UPDATE auth_flow SET verifier = verifier WHERE`]),
  b("providers", "coming back may leave the app", ["providers", `if !for_app && (purpose == "link" || !is_path_here(asked))`, `if !for_app && purpose == "link"`]),
  b("providers", "// may follow", ["words", "path.len() > 1 && path.byte(1) == '/'", "false"]),
  b("providers", "a backslash may follow", ["words", `b >= 127 || b == '\\\\' {`, "b >= 127 {"]),
  b("providers", "the id alone names a person", ["ways", "WHERE provider = $provider AND provider_user_id", "WHERE $provider <> '' AND provider_user_id"]),
  b("providers", "the last way in can go", ["providers", "if ways_in(s, user.id)?.is_empty() &&", "if false &&"]),
  b("account", "linking needs no fresh sign-in", ["providers", "let who = need_fresh_user(s, v, mut cookies)?\n    count_start", "let who = need_user(s, v, mut cookies)?\n    count_start"]),
  b("providers", "redirects are followed with the secret", ["../native/authism.c", "CURLOPT_FOLLOWLOCATION, 0L", "CURLOPT_FOLLOWLOCATION, 1L"]),
  pg("providers reset", "changes don't wait for each other", ["sessions", "UPDATE auth_user SET updated_at = $time WHERE id = ${who.user.id} RETURNING *", "SELECT * FROM auth_user WHERE id = ${who.user.id} AND $time > 0"]),
  pg("sign-up", "two sign-up links wait for each other forever", ["accounts", "            let user = create_user(link.email, name, true)?\n            use_link(token, .SignUp)?", "            use_link(token, .SignUp)?\n            let user = create_user(link.email, name, true)?"]),

  b("limits", "guesses are not counted", ["limits", "if row.count > most", "if false"], ["limits", "AND count >= $most AND", "AND count >= 1000 * $most AND"]),
  b("limits", "limits never end", ["limits", "WHEN auth_limit.resets_at <= $time", "WHEN 1 = 0 AND auth_limit.resets_at <= $time"], ["limits", "AND count >= $most AND resets_at > $time", "AND count >= $most AND $time > 0"]),
  b("limits", "no limit per account from everywhere", ["limits", `    if email is .Some(who) { count("sign_in_email:$who", 100, DAY)? }\n`, ""]),
  b("limits", "the owner signing in hands out new guesses", ["accounts", "forgive_sign_in(v.network(), who)\n            start", "forgive_reset(v.network(), who)\n            start"]),
  b("limits", "a reset leaves the account paused", ["accounts", "forgive_reset(v.network(), link.email)", ""]),
  b("limits", "a blocked address still writes a row per email", ["limits", "if full is .Some(row) {", "if full is .Some(row) && row.resets_at < 0 {"]),
  b("limits", "sign-up mails use up the resets", ["limits", "mail:$kind:$email", "mail:$email"]),

  b("unconfirmed", "an unproven address counts as proven", ["accounts", "create_user(email, name, false)", "create_user(email, name, true)"]),
  b("unconfirmed", "an unproven account signs in", ["accounts", "if same.must_prove(s) is .Some(_)", "if false"]),
  b("unconfirmed", "a linked provider skips the confirming", ["providers", "if user.must_prove(s) is .Some(_) { return .MustConfirm { user: user.clone() } }", ""]),
  b("unconfirmed", "an old session renews itself for ever", ["accounts", "if who.user.must_prove(s) is .Some(_) || ", "if "]),
  b("unconfirmed", "a squatter's Google outlives the proof", ["ways", "AND provider <> $own", "AND provider <> $own AND provider = $PASSWORD"]),
  b("unconfirmed", "a squatter kills the owner's links", ["sessions", " AND purpose <> 'reset_password'", ""]),
  b("unconfirmed", "strangers get notices", ["links", "if user.email_confirmed_at is .Some(_) { if user.email", "if true { if user.email"]),
  b("unconfirmed", "a reset proves nothing", ["ways", "SET email_confirmed_at = ${now()}, from_mail = 1", "SET from_mail = 1"]),
  b("unconfirmed", "a changed address stays unproven", ["accounts", "email = ${link.email}, email_confirmed_at = ${now()},", "email = ${link.email},"]),
  b("unconfirmed", "the real owner is told they have an account", ["links", "{ send_confirm(s, user.id, email)? } else if has_room", "{ send(s, email, already_mail(s))? } else if has_room"]),
  b("unconfirmed", "endless accounts from one address", ["accounts", "    count_sign_up(v.network())?\n", ""]),
  b("settings", "a tenant's name that can never match", ["catalog", "if !words.contains(value) && !is_uuid(value)", "if false"]),
  b("settings", "a pretend provider in production", ["settings", "if https { fail bad(name,", "if false { fail bad(name,"]),
  b("settings", "mails printed in production", ["settings", "if confirm == .Terminal && (setting(\"AUTH_URL\")", "if false && (setting(\"AUTH_URL\")"]),
  b("settings", "missing mail turns confirmation off", ["settings", `setting("AUTH_CONFIRM_EMAIL") ?? "on"`, `setting("AUTH_CONFIRM_EMAIL") ?? (if setting("SMTP_HOST") is .Some(_) { "on" } else { "off" })`]),
  b("settings", "plain http in production", ["settings", "if !https && !is_this_machine(read.host)", "if false"]),
  b("settings", "a pretend provider anywhere", ["settings", "if !is_this_machine(read_url(name, value)?.host)", "if false"]),
  b("sign-in", "a password in the log", ["accounts", "    // An address in a bad form is nobody's.\n", "    std.sys.Stdio.eprintln(password)\n"]),
  b("token", "a JWT that lives a day", ["tokens", "exp: time + 5 * MINUTE", "exp: time + DAY"]),
  b("token", "a JWT signed with another key", ["tokens", "let _ = Native.sign(mut signature, mut len, text, secret)", "let _ = Native.sign(mut signature, mut len, claims.sub, secret)"]),
  b("linking", "a session forgets which provider opened it", ["providers", ".Some(p.id.clone()))?", ".None)?"]),
  b("linking", "a password without showing the inbox", ["accounts", " || who.user.must_show_inbox()", ""]),
  b("linking", "another email without showing the inbox", ["accounts", "    if who.user.must_show_inbox() { fail ask_for_inbox(s, v, who.user)? }\n", ""]),
  b("linking unconfirmed", "asked for the inbox, but no mail comes", ["accounts", "    confirm_later(v.network(), user)?\n    No {", "    No {"]),
  b("linking", "a first reset keeps nobody's provider", ["ways", `came_with(v, user_id)? ?? ""`, `""`]),
  b("linking", "a first reset keeps any provider", ["ways", `let own = came_with(v, user_id)? ?? ""`, `let all = [one.clone() for one in ways_of(user_id)? if one != PASSWORD]\n    let own = if all.is_empty() { "" } else { all[0].clone() }`]),
  b("linking", "a first reset believes another account's session", ["sessions", "AND user_id = $user_id AND expires_at", "AND $user_id <> '' AND expires_at"]),
  b("linking", "an unlinked provider still counts as what opened the session", ["providers", `let _ = sql"UPDATE auth_session SET provider = NULL WHERE user_id = \${user.id} AND provider = $id".exec()?`, ""]),
  b("linking", "a copied cookie outlives an unlink", ["providers", "change_token(who.session.id)?", `NewSession { session: who.session.clone(), token: v.session.clone() ?? "" }`]),
  b("linking", "unlinking counts as a fresh sign-in", ["providers", "change_token(who.session.id)?", "change_token(who.session.id)?\n            let _ = sql\"UPDATE auth_session SET created_at = ${now()} WHERE id = ${who.session.id}\".exec()?"]),
  b("linking", "nobody hears that a password still opens it", ["mail", `if ways.contains(PASSWORD) { names.push(password.clone()) }`, `let _ = password`]),
  b("providers", "a percent sign runs ids into each other", ["exchange", `std.text.replace(text, "%", "%25")`, "text"]),
  b("providers linking", "a provider at the old server counts as a way in", ["exchange", "if parts.len() != paths.len() || parts[i] != as_part(given) { return false }", ""]),
  b("providers", "half a character is a permanent id", ["exchange", ` || part.contains("\\u{FFFD}")`, ""]),
  b("providers linking", "a broken list is an empty one", ["exchange", `if !answer.is_array() { fail Broken { what: "it did not answer with a list" } }`, ""]),
  b("providers", "only access_denied is a no", ["providers", ` || p.texts("cancelled").contains(error)`, ""]),
  b("providers", "HEAD uses up the way back", ["auth", "if v.is_head { fail No { why: .NotFound } }", ""]),
  b("providers", "an old error stays in the address", ["providers", "if !is_called(part, name) {", "if true {"]),
  b("providers", "a huge form is read", ["providers", "if raw.len() > 16 * 1024 { return No { why: .TooLarge }.answer() }", ""]),
  b("providers trouble", "our own trouble is a blank page", ["providers", `            log_failure(p, "the database said $e")\n            go_to(back_with(s, mine, .Failed))`, `            log_failure(p, "the database said $e")\n            No { why: .Internal }.answer()`]),
  b("providers", "discovery must name a user address", ["exchange", `if name == "userinfo_endpoint" && (look(found, name) ?? std.json.Value.Null).is_null() { continue }`, ""]),
  b("providers", "the issuer's own query is lost", ["exchange", `if address.contains("?") { "&" } else { "?" }`, `if address.contains("?") { "?" } else { "?" }`]),

  b("limits", "endless hashing with one's own session", ["accounts", "    count_password(who.user.id)?\n", ""]),
  b("limits", "endless hashing with a link", ["accounts", "    count_password(hash_secret(token))?\n", ""]),
  b("limits", "one inbox gets any number of links", ["links", "if has_room(purpose.name(), email)? {", "if true {"]),
  b("limits", "one inbox hears without end that it has an account", ["links", `if has_room("account_exists", email)? {`, "if true {"]),
  b("limits", "asking is counted, and not the mail", ["accounts", "    Later.put(.Reset { email })", `    let _ = has_room("reset_password", email)?\n    Later.put(.Reset { email })`]),
  b("limits", "a full inbox is told to the visitor", ["accounts", "    Later.put(.Reset { email })", `    if !has_room("reset_password", email)? { fail No { why: .TooMany { wait: 60 } } }\n    Later.put(.Reset { email })`]),
  b("limits", "a finished reset leaves the inbox full", ["limits", `, "mail:reset_password:$email"`, ""]),
  b("limits", "anyone can use up a new address", ["limits", "mail:change_email:$user_id:$email", "mail:change_email:$email"]),
  b("account", "nobody hears about a change to a taken address", ["links", "            .Some(user) => send_taken(s, user, email)?,\n        },\n        .Code", "            .Some(_) => (),\n        },\n        .Code"]),
  b("trouble", "a limit that can't be cleared undoes the answer", ["limits", "needs { sql.Db, std.sys.Stdio } {", "needs { sql.Db } fails { sql.Error } {"], ["limits", `logged("A limit was not cleared", try clear(key))`, "clear(key)?"],
    ["limits", `forgive(["sign_in:$email:$network"])`, `forgive(["sign_in:$email:$network"])?`], ["limits", `"mail:reset_password:$email"])`, `"mail:reset_password:$email"])?`],
    ["limits", `forgive(["mail:sign_in:$email:$network"])`, `forgive(["mail:sign_in:$email:$network"])?`], ["codes", "forgive_code(v.network(), sent.email)", "forgive_code(v.network(), sent.email)?"],
    ["accounts", "forgive_sign_in(v.network(), who)", "forgive_sign_in(v.network(), who)?"], ["accounts", "forgive_reset(v.network(), link.email)", "forgive_reset(v.network(), link.email)?"]),
  b("trouble", "an address in the log", ["mail", "the mail server said $said", "the mail server said $said to $to"]),
  b("trouble", "waiting mails are lost on the way out", ["links", "now() > at + LAST_MAILS", "now() >= at"]),
  b("settings", "spaces belong to a setting", ["settings", "let value = std.text.trim(raw)", "let value = raw.clone()"]),
  b("settings", "mail settings without a server", ["settings", `if setting("SMTP_HOST") is .None {`, "if false {"]),
  b("providers", "linking may leave the app", ["providers", "if !is_path_here(redirect_url)", "if false"]),
  b("sessions", "the hourly renewal brings a replaced token back", ["sessions", "WHERE id = ${session.id} AND token_hash = $hash\"", "WHERE id = ${session.id}\""]),
  b("sessions", "a session that ended is renewed all the same", ["sessions", "AND token_hash = $hash\".exec()? == 0 { return .None }", "AND token_hash = $hash\".exec()? < 0 { return .None }"]),
  b("linking", "a request under way outlives its cookie", ["sessions", "WHERE id = ${who.session.id} AND token_hash = ${who.session.token_hash} AND expires_at", "WHERE id = ${who.session.id} AND expires_at"]),
  b("linking", "an account deleted while it links is a crash", ["providers", ".Some(need_held(one)?.user.id)", ".Some(one.user.id.clone())"]),
  pg("linking", "a link to another email outlives a reset", ["links", "if hold(who)? is .None { .None } else {", "if false { .None } else {"]),
  pg("linking", "an unlink keeps someone in who signs out", ["accounts", "sql\"DELETE FROM auth_session WHERE id = ${session.id}\".exec()?", "sql\"DELETE FROM auth_session WHERE token_hash = $hash\".exec()?"]),
  b("requests", "an id that can't be one asks for a sign-in first", ["accounts", "    if !is_id(id) { fail No { why: .NotFound } }\n    let who = need_user(s, v, mut cookies)?\n", "    let who = need_user(s, v, mut cookies)?\n    if !is_id(id) { fail No { why: .NotFound } }\n"]),
  b("providers", "a visit that isn't there ends a page's own", ["providers", "let .Some(mine) = flow else { return go_to", "let .Some(mine) = flow else { cookies.clear_flow(s, false); return go_to"]),
  b("providers", "an app may post to a callback", ["auth", "if req.method() != .Post || is_app(req) { return .None }", "if req.method() != .Post { return .None }"]),
  b("organizations", "what was typed is looked at before whether there is mail", ["organizations", "    if !s.mails() { fail No { why: .MethodOff } }\n    let typed = v.text(\"email\")?\n    let role = need_role(v.text(\"role\")?)?\n", "    let typed = v.text(\"email\")?\n    let role = need_role(v.text(\"role\")?)?\n    if !s.mails() { fail No { why: .MethodOff } }\n"]),
  b("organizations", "an invitation goes with an account that has its address", ["accounts", "            let _ = sql\"DELETE FROM auth_user WHERE id = ${user.id}\".exec()?\n", "            if s.organizations { let _ = sql\"DELETE FROM auth_invitation WHERE email = ${user.email}\".exec()? }\n            let _ = sql\"DELETE FROM auth_user WHERE id = ${user.id}\".exec()?\n"]),
  b("organizations", "without mail a link that opens the account is printed", ["organizations", "if why == .ConfirmEmail && s.mails() {", "if why == .ConfirmEmail {"], ["accounts", "    if !s.mails() { return No { why: .MethodOff } }\n    confirm_later", "    confirm_later"], ["mail", "if s.confirm == .Terminal {", "if s.smtp is .None {"]),
  b("organizations", "an organization's id that can't be one asks for a sign-in first", ["organizations", "    if parts[2] == \"organizations\" { for at in [3u64, 5] { if parts.len() > at && !is_id(parts[at]) { fail No { why: .NotFound } } } }\n", ""]),
  pg("reset", "deleting the account stops the mail", ["links", "make_link(purpose, email, still_there, seconds)", "make_link(purpose, email, user_id, seconds)"]),
  b("reset", "a dead reset link looks fine", ["links", "if link.purpose == Purpose.ResetPassword.name() && opens_account(link)? is .None { fail No { why: .InvalidToken } }", ""]),
  b("linking", "a notice names what opens nothing", ["ways", "opens(s, one.provider, one.provider_user_id)", "true"]),
  b("providers", "no access token is fine", ["exchange", `if look_text(answer, "access_token") is .None { fail Broken { what: "it sent no access token" } }`, ""]),
  b("trouble", "a mail is not tried a moment later", ["mail", "for pause in [0i64, 1_000, 3_000, -1]", "for pause in [0i64, -1]"]),
  b("trouble", "trouble with the old session undoes a sign-in", ["sessions", "needs { sql.Db, Native, std.sys.Clock, std.sys.Stdio } {\n    logged(\"An old session was not ended\", try end_this(v))", "needs { sql.Db, Native, std.sys.Clock, std.sys.Stdio } fails { sql.Error } {\n    end_this(v)?"],
    ["accounts", "start_session(s, v, made, mut cookies)", "start_session(s, v, made, mut cookies)?"], ["providers", "start_session(s, v, made, mut cookies)", "start_session(s, v, made, mut cookies)?"],
    ["apps", "start_session(s, v, made, mut cookies)", "start_session(s, v, made, mut cookies)?"], ["codes", "start_session(s, v, made, mut cookies)", "start_session(s, v, made, mut cookies)?"]),
  b("providers", "another site can start a sign-in", ["providers", "if !for_app && v.is_from_elsewhere {", "if false {"]),
  b("providers", "reading ahead sets off for the provider", ["requests", "!is_head && !reads_ahead &&", "!is_head && (!reads_ahead || true) &&"]),
  b("providers", "a picture sets off for the provider", ["requests", `(header_text(req, "sec-fetch-dest", ", ") ?? "document") == "document"`, "true"]),
  b("providers", "a look sets off for the provider", ["requests", "!is_head && !reads_ahead &&", "!reads_ahead &&"]),
  b("limits", "a full limit ends as trouble", ["providers", `"error", "too_many_requests"`, `"error", "sign_in_failed"`]),
  b("requests", "the limit is heard before the sign-in", ["providers", "    let who = need_fresh_user(s, v, mut cookies)?\n    count_start(v.network())?", "    count_start(v.network())?\n    let who = need_fresh_user(s, v, mut cookies)?"]),

  b("codes", "any browser may use a code", ["secrets", `"$secret.$code"`, `"$code"`]),
  b("codes", "a leaked table gives the codes away", ["secrets", `let _ = Native.hmac_sha256(mut out, "$secret.$code", key)`, `let _ = Native.sha256(mut out, "$secret.$code")`]),
  b("codes", "a code works twice", ["codes", `sql"DELETE FROM auth_token WHERE token_hash = \${sent.token_hash} AND expires_at`, `sql"UPDATE auth_token SET purpose = purpose WHERE token_hash = \${sent.token_hash} AND expires_at`]),
  b("codes", "a code never expires", ["codes", " AND expires_at > ${now()}", ""]),
  b("codes", "as many tries as you like", ["codes", "if !count_code_try(v.network(), mine)? {", "if !count_code_try(v.network(), mine)? && false {"]),
  b("codes", "made-up cookies are not counted", ["limits", `    count("sign_in_address:$network", 100, 15 * MINUTE)?\n    in_time`, "    in_time"]),
  b("codes", "endless codes to one inbox", ["limits", `    count("mail:sign_in:$email", 10, HOUR)?\n`, ""]),
  b("codes", "one stranger uses up the owner's codes", ["limits", `count("mail:sign_in:$email:$network", 5, HOUR)?`, `count("mail:sign_in:$email:", 5, HOUR)?`]),
  b("codes", "a stranger's password outlives the code", ["codes", "let gone = take_back(v, user.id)?", "let gone: Vec<str> = []"]),
  b("codes", "a stranger stays signed in after the code", ["codes", `                end_everything(s, user.id, "")?\n`, ""]),
  b("codes", "a code takes out what a provider proved", ["codes", "} else if user.email_confirmed_at is .None {", "} else if user.from_mail == 0 {"], ["codes", "} else if user.from_mail == 0 {\n                // A provider", "} else if user.from_mail == 2 {\n                // A provider"]),
  b("codes", "nobody hears what else opens the account", ["codes", "if !others.is_empty() {", "if false {"]),
  pg("codes", "the slower of two first codes fails", ["codes", "    if entered is .None { entered = enter_with_code(s, v, sent)? }\n", ""]),
  b("codes", "a reset leaves the codes", ["accounts", "(user_id = $id OR purpose = 'sign_in')", "user_id = $id"]),
  b("codes", "a code counts as a way in without the inbox", ["providers", "!(s.code_key is .Some(_) && user.from_mail == 1)", "!(s.code_key is .Some(_))"]),
  b("codes", "a code is no way in", ["providers", "!(s.code_key is .Some(_) && user.from_mail == 1)", "true"]),
  b("codes", "the password can be unlinked", ["providers", "    if id == PASSWORD { fail No { why: .NotFound } }\n", ""]),
  b("codes", "pages can read the cookies", ["requests", "secure: s.https,", "secure: s.https, http_only: false,"]),
  b("settings", "the cookie of a code has a plain name on https", ["requests", `cookie_name(s, "auth_code")`, `"auth_code"`]),
  b("codes", "a code in the log", ["codes", "    // People type it with the space it is shown with.\n", "    std.sys.Stdio.eprintln(typed)\n"]),
  b("codes", "codes without a key", ["codes", "let .Some(key) = s.code_key else { fail No { why: .MethodOff } }", "let key = s.code_key.clone() ?? std.Vec.zeroed_u8(32)"]),
  b("codes", "a short key for codes", ["settings", "if key.len() != 32 {", "if key.is_empty() {"]),
  b("codes", "codes with nothing to send them", ["settings", "if !mails { fail bad(", "if false { fail bad("]),

  b("apps", "an app address may only start like one on the list", ["providers", "let for_app = s.app_urls.contains(asked)", "let for_app = [one.clone() for one in s.app_urls if asked.starts_with(one)].len() > 0"]),
  b("apps", "any address may be an app's", ["providers", "let for_app = s.app_urls.contains(asked)", `let for_app = asked.contains(":/")`]),
  b("apps", "an app needs no challenge", ["providers", `as_secret(challenge ?? "") is .Some(_) && (method`, `(challenge ?? "none") != "" && (method`]),
  b("apps", "a plain challenge will do", ["providers", ` && (method ?? "S256") == "S256"`, ""]),
  b("apps", "a page may ask for a code in its address", ["providers", "else { challenge is .None && method is .None }", "else { true }"]),
  b("apps", "the verifier isn't looked at", ["apps", "AND code_challenge = ${challenge_of(verifier)}", "AND code_challenge <> ${verifier}"]),
  b("apps", "a wrong verifier uses the code up", ["apps", "let .Some(row) = found else { fail No { why: .InvalidCode } }", "let .Some(row) = found else {\n        let _ = sql\"DELETE FROM auth_token WHERE token_hash = ${hash_secret(code)}\".exec()?\n        fail No { why: .InvalidCode }\n    }"]),
  b("apps", "an app's code works twice", ["apps", `sql"DELETE FROM auth_token WHERE`, `sql"UPDATE auth_token SET purpose = purpose WHERE`]),
  b("apps", "an app's code never ends", ["apps", " AND expires_at > ${now()}", ""]),
  b("apps", "an app's code lives an hour", ["apps", "$time, ${time + MINUTE}", "$time, ${time + HOUR}"]),
  b("apps", "an app's code is stored as it is", ["apps", "${hash_secret(code)}", "$code"]),
  b("apps", "a code for linking signs in", ["apps", "AND purpose = $purpose", "AND $purpose <> ''"], ["apps", `let row = find_app_code("app_sign_in", code, verifier)?`, `let row = find_app_code("app_sign_in", code, verifier)?\n    if row.user_id is .None { row.user_id = owner_of(row.provider, row.provider_user_id ?? "")? }`]),
  b("apps", "a code for GitHub links Google", ["apps", "    if row.provider != id { fail No { why: .InvalidCode } }\n", ""]),
  b("apps", "the app's visit signs the phone's browser in", ["providers", `.Code { code } => with_part(`, `.Code { code } => {\n            if owner_of(p.id, person.id)? is .Some(owner) { start_session(s, v, make_session(v, owner, .None)?, mut cookies) }\n            with_part(`], ["providers", `flow.redirect_url, "code", code),`, `flow.redirect_url, "code", code) },`]),
  b("apps", "an app is stopped when the browser says cross-site", ["providers", "if !for_app && v.is_from_elsewhere {", "if v.is_from_elsewhere {"]),
  b("apps", "a visit that isn't there ends an app's own", ["providers", "let .Some(mine) = flow else { return go_to", "let .Some(mine) = flow else { cookies.clear_flow(s, true); return go_to"]),
  b("apps", "an app's address that isn't on the list may come from another site", ["providers", "if !for_app && v.is_from_elsewhere {", "if !for_app && !asked.contains(\":\") && v.is_from_elsewhere {"]),
  b("apps", "a code for linking signs in whoever has that provider's account", ["apps", "    let row = find_app_code(\"app_sign_in\", code, verifier)?\n", "    let row = try { find_app_code(\"app_sign_in\", code, verifier)? } catch {\n        No { .. } => {\n            let linking = find_app_code(\"app_link\", code, verifier)?\n            linking.user_id = owner_of(linking.provider, linking.provider_user_id ?? \"\")?\n            linking\n        },\n        _ => ?,\n    }\n"]),
  b("apps", "an app's trouble ends on the web page", ["providers", "flow.user_id is .Some(_) || flow.code_challenge is .Some(_)", "flow.user_id is .Some(_)"]),
  b("apps", "a full limit is not told to the app", ["providers", `if for_app { going.redirect_url.clone() } else { "/sign-in" }`, `"/sign-in"`]),
  b("apps", "pages can pass for an app", ["requests", "return origin is .None && site is .None", "return true"]),
  b("apps", "only the origin tells a page", ["requests", "return origin is .None && site is .None", "return origin is .None"]),
  b("apps", "only Sec-Fetch-Site tells a page", ["requests", "return origin is .None && site is .None", "return site is .None"]),
  b("apps", "pages get the token too", ["requests", "if c.is_app { c.token = .Some(token.clone()) } else {", "c.token = .Some(token.clone())\n    if !c.is_app {"]),
  b("apps", "pages get the secret of a mailed code", ["requests", "if c.is_app { c.request = .Some(secret.clone()) } else {", "c.request = .Some(secret.clone())\n    if !c.is_app {"]),
  b("apps", "an app gets a cookie", ["requests", "if c.is_app { c.token = .Some(token.clone()) } else { c.renew_session(s, token, expires_at) }", "if c.is_app { c.token = .Some(token.clone()) }\n    c.session = cookie(s, session_cookie(s), token, expires_at - now())"]),
  b("apps", "a bad token falls back on the cookie", ["requests", `let cookies = if app { "" } else {`, "let cookies = {"], ["requests", `session: if app { as_secret(bearer_of(req) ?? "") } else { our_cookie(cookies, session_cookie(s)) }`, `session: if as_secret(bearer_of(req) ?? "") is .Some(token) { .Some(token) } else { our_cookie(cookies, session_cookie(s)) }`]),
  b("apps", "the cookie wins over the token", ["requests", `let cookies = if app { "" } else {`, "let cookies = {"], ["requests", `session: if app { as_secret(bearer_of(req) ?? "") } else { our_cookie(cookies, session_cookie(s)) }`, `session: if our_cookie(cookies, session_cookie(s)) is .Some(token) { .Some(token) } else { as_secret(bearer_of(req) ?? "") }`]),
  b("apps", "Basic counts as a token", ["requests", `if std.text.ascii_lower_str(parts[0]) != "bearer"`, `if std.text.ascii_lower_str(parts[0]) != "bearer" && parts[0] != "Basic"`]),
  b("apps", "a mailed code works in any browser that knows the secret", ["codes", `if v.is_app { as_secret(v.text("request")?) } else { v.coder.clone() }`, `if v.maybe_text("request")? is .Some(told) { as_secret(told) } else { v.coder.clone() }`]),
  b("apps", "signing out everywhere leaves a code", ["accounts", `let _ = sql"DELETE FROM auth_token WHERE user_id = \${user.id} AND purpose = 'app_sign_in'".exec()?`, ""]),
  b("apps", "an app's code passes for a link", ["links", "\n        AND purpose IN ('sign_up', 'reset_password', 'change_email')", ""], ["links", `SELECT purpose, email, user_id FROM`, `SELECT purpose, COALESCE(email, '') AS email, user_id FROM`]),
  b("apps", "linking from an app needs no fresh sign-in", ["apps", "need_fresh_user(s, v, mut cookies)?", "need_user(s, v, mut cookies)?"]),
  b("apps", "a careless app address is taken", ["settings", "if !is_app_address(one) {", "if false {"]),
  b("apps", "a pattern is taken for an address", ["settings", "b == '?' || b == '#' || b == '*' || b == '@' || b == '\\\\' { return false } }\n    if text.starts_with", "b == '\\\\' { return false } }\n    if text.starts_with"]),
  b("apps", "a scheme that anyone could take", ["settings", `parts[0].contains(".") && `, ""]),
  b("apps", "an app's address on the site itself", ["settings", "is_same_origin(one, url)", "false"]),
  b("apps", "an app's address on the site itself, with a dot", ["settings", "    if host.ends_with(\".\") { host = host[0..host.len() - 1].clone() }\n", ""]),
  b("apps", "a visit for an app takes a page's place", ["requests", `cookie_name(s, "auth_app_flow")`, `cookie_name(s, "auth_flow")`]),
  b("apps", "an app goes to the provider itself", ["providers", "    if v.is_app { fail No { why: .InvalidRequest } }\n    let asked", "    let asked"]),

  b("organizations", "anyone may look into any organization", ["organizations", "WHERE o.id = $id AND m.user_id = ${who.user.id}", "WHERE o.id = $id AND m.user_id <> '' AND ${who.user.id} <> '' LIMIT 1"]),
  b("organizations", "a stranger learns that it exists", ["organizations", "let .Some(row) = found else { fail No { why: .NotFound } }", `let .Some(row) = found else { fail No { why: if sql"SELECT id FROM auth_organization WHERE id = $id".scalar_opt<str>()? is .Some(_) { .NotAllowed } else { .NotFound } } }`]),
  b("organizations", "members do what admins do", ["organizations", "if mine == .Member { fail No { why: .NotAllowed } }", ""], ["organizations", "if role.rank() < least.rank() { fail No { why: .NotAllowed } }", ""]),
  b("organizations", "admins do what owners do", ["organizations", "if role.rank() > mine.rank() {", "if role.rank() > 9 && mine.rank() > 9 {"]),
  b("organizations", "an admin takes an owner down", ["organizations", "may_touch(mine, [theirs, role])?", "may_touch(mine, [role])?"]),
  b("organizations", "an admin takes an owner out", ["organizations", "if !is_me { may_touch(mine, [theirs])? }", ""]),
  b("organizations", "an admin makes itself an owner", ["organizations", "may_touch(mine, [theirs, role])?", "may_touch(mine, [theirs])?"]),
  b("organizations", "members see the invitations", ["organizations", "let _ = need_member(s, v, id, .Admin, mut cookies)?", "let _ = need_member(s, v, id, .Member, mut cookies)?"]),
  b("organizations", "the last owner may delete the account", ["accounts", "            if s.organizations { leave_all(user.id)? }\n", ""]),
  pg("organizations", "two owners leave at once", ["organizations", `sql"UPDATE auth_organization SET updated_at = \${now()} WHERE id = $id".exec()? > 0`, `sql"SELECT id FROM auth_organization WHERE id = $id AND \${now()} > 0".scalar_opt<str>()? is .Some(_)`]),
  pg("organizations", "an organization outlives an account deleted at that moment", ["organizations", "let user = need_held(who)?.user\n            let _ = sql\"INSERT INTO auth_organization", "let user = who.user.clone()\n            let _ = sql\"INSERT INTO auth_organization"]),
  b("organizations", "anyone who has the link gets in", ["organizations", `if (user.email ?? "") != found.email {`, "if false {"]),
  b("organizations", "an address nobody proved gets in", ["organizations", "if user.is_unproven() { fail No { why: .ConfirmEmail } }", ""]),
  b("organizations", "an invitation works twice", ["organizations", "DELETE FROM auth_invitation WHERE token_hash = ${hash_secret(token)}", "UPDATE auth_invitation SET role = role WHERE token_hash = ${hash_secret(token)}"]),
  b("organizations", "an invitation never expires", ["organizations", " AND i.expires_at > ${now()}", ""], ["organizations", "AND expires_at > ${now()} RETURNING", "RETURNING"]),
  b("organizations", "invitations are stored as they are", ["organizations", "${hash_secret(token)}", "$token"]),
  b("organizations", "whoever is taken out left a way back", ["organizations", `let _ = sql"DELETE FROM auth_invitation WHERE organization_id = $id AND invited_by = $user_id".exec()?`, `let _ = sql"SELECT count(*) FROM auth_invitation WHERE organization_id = $id AND invited_by = $user_id".scalar<i64>()?`]),
  b("organizations", "someone taken out a moment ago still invites", ["organizations", "    let .Some(role) = role_of(id, who.user.id)? else { fail No { why: .NotFound } }\n    role", "    role_of(id, who.user.id)? ?? .Admin"]),
  b("organizations", "an admin swaps an owner's invitation", ["organizations", "            if waiting is .Some(name) { may_touch(mine, [read_role(name) ?? .Owner])? }\n", "            let _ = waiting\n"]),
  b("organizations", "an admin takes an owner's invitation back", ["organizations", "            may_touch(mine, [read_role(name) ?? .Owner])?\n            true", "            let _ = name\n            true"]),
  b("organizations", "an invitation of another organization can be taken back", ["organizations", "WHERE id = $invitation AND organization_id = $id RETURNING", "WHERE id = $invitation AND $id <> '' RETURNING"]),
  b("organizations", "the last owner may step down", ["organizations", "if role.rank() < theirs.rank() { end_invitations_of(id, user_id)? }\n            if theirs == .Owner { need_owner(id)? }", "if role.rank() < theirs.rank() { end_invitations_of(id, user_id)? }"]),
  b("organizations", "the last owner may leave", ["organizations", "WHERE id = $user_id)\".exec()?\n            if theirs == .Owner { need_owner(id)? }", "WHERE id = $user_id)\".exec()?"]),
  b("organizations", "an organization without an owner keeps everyone in", ["organizations", `if (left ?? "") == "owner" {`, `if (left ?? "") != "" {`]),
  b("organizations", "an owner's changes need no fresh sign-in", ["organizations", "if touched.contains(.Owner) { must_be_fresh(who)? }", ""]),
  pg("organizations", "an old sign-in takes out someone who just became an owner", ["organizations", "            fresh_for(who, [theirs])?\n", ""], ["organizations", "let who = need_member(s, v, id, .Member, mut cookies)?.who\n", "let who = need_member(s, v, id, .Member, mut cookies)?.who\n    if role_of(id, user_id)? is .Some(seen) { fresh_for(who, [seen])? }\n"]),
  b("organizations", "deleting it needs no fresh sign-in", ["organizations", "    must_be_fresh(who)?\n    let _ =", "    let _ ="]),
  b("organizations", "a role is looked at after what was typed", ["organizations", "let role = need_role(v.text(\"role\")?)?\n    let m =", "let role = need_role(v.text(\"role\")?)?\n    let _ = need_email(typed)?\n    let m ="]),
  b("organizations", "someone taken out comes back with an invitation to their new address", ["organizations", "AND email = (SELECT email FROM auth_user WHERE id = $user_id)", "AND email = 'nobody' AND $user_id <> ''"]),
  b("organizations", "invitations sent from the account outlive a reset", ["sessions", "    if s.organizations { end_invitations_by(user_id)? }\n", ""]),
  b("organizations", "an account that nobody proved sends invitations", ["organizations", "    if m.who.user.is_unproven() { fail ask_for_inbox(s, v, m.who.user)? }\n", ""]),
  b("organizations", "each organization mails the same address again", ["limits", "mail:invitation:$user_id:$email", "mail:invitation:$user_id:$email:${std.sys.Clock.now()}"]),
  b("organizations", "one network invites without end", ["limits", `    count("invite_address:$network", 100, DAY)?\n`, ""]),
  b("organizations", "endless invitations", ["limits", `    count("invite:$user_id", 50, DAY)?\n`, ""]),
  b("organizations", "endless organizations", ["organizations", "    count_organization(who.user.id)?\n", ""]),
  b("organizations", "organizations that nobody switched on", ["organizations", "    if !s.organizations { fail No { why: .MethodOff } }\n", ""]),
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
  const { output } = await run(["bun", "run.ts", ...tests], resolve(here, "../suite"), { AUTHISM_CMD: program, AUTHISM_DIR: here, AUTHISM_AT_ONCE: "2", AUTHISM_ORGANIZATIONS: "on" })
  const failed = [...new Set([...output.matchAll(/^\(fail\) (.+?) \[/gm)].map((m) => m[1]!))]
  return { failed, passed: Number(/^(\d+) passed/m.exec(output)?.[1] ?? 0), output }
}

/** The files that change for this flaw, with it in them. */
function broken({ flaw, changes }: Break) {
  const files: Record<string, string> = {}
  for (const [name, from, to] of changes) {
    const path = name.includes("/") ? name.replace("../", "") : `src/${name}.blood`
    const before = files[path] ?? readFileSync(join(whole, path), "utf8")
    files[path] = typeof from === "string" ? before.replaceAll(from, () => to) : before.replace(from, () => to)
    if (files[path] === before) throw new Error(`"${flaw}" no longer matches ${path}: bring it up to date`)
  }
  return files
}

/** Copies the code as it is now, so that you can go on working on it. */
function copyTo(lane: string) {
  mkdirSync(join(lane, "blood"), { recursive: true })
  for (const part of ["src", "native", "package.blood", "package.lock"]) cpSync(join(whole, part), join(lane, "blood", part), { recursive: true })
  symlinkSync(resolve(here, "../demo"), join(lane, "demo"))
}

/** A lane keeps its folder, so Blood builds only what a flaw changes. */
async function tryOne(one: Break | null, lane: string): Promise<boolean> {
  const files = one ? broken(one) : {}
  const program = join(lane, "authism")
  try {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(lane, "blood", path), text)
    rmSync(program, { force: true })
    await build(join(lane, "blood"), program)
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
    for (const path of Object.keys(files)) writeFileSync(join(lane, "blood", path), readFileSync(join(whole, path)))
  }
}

const root = mkdtempSync(join(tmpdir(), "authism-breaks-"))
const whole = join(root, "whole")
let caught = 0
try {
  for (const part of ["src", "native", "package.blood", "package.lock"]) cpSync(join(here, part), join(whole, part), { recursive: true })
  const stale = BREAKS.flatMap((one) => {
    try {
      broken(one)
      return []
    } catch (error) {
      return [(error as Error).message]
    }
  })
  if (stale.length) throw new Error(stale.join("\n"))
  const lanes = ["1", "2", "3"].map((name) => join(root, name))
  for (const lane of lanes) copyTo(lane)
  await tryOne(null, lanes[0]!)
  const queue = [...chosen]
  await Promise.all(lanes.map(async (lane) => {
    for (let one = queue.shift(); one; one = queue.shift()) if (await tryOne(one, lane)) caught++
  }))
  // The same folder once more: every flaw is out again, and the machine still works.
  for (const lane of lanes) await tryOne(null, lane)
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(`\n${kind}: ${caught} of ${chosen.length} flaws caught`)
process.exit(caught === chosen.length ? 0 : 1)
