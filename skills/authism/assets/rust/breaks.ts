// Breaks the code on purpose, one flaw at a time, and checks that the suite notices each.
//   bun breaks.ts [part of a name]
// AUTHISM_DATABASES: what to try each on, separated by spaces. Default: sqlite. Another is an address
// like the suite's AUTHISM_DATABASE. Built files go to CARGO_TARGET_DIR, a few hundred MB per lane.
import { cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { join, resolve } from "node:path"

type Edit = [file: string, from: string | RegExp, to: string]
type Kind = "sqlite" | "postgres"
type Break = { tests: string; flaw: string; edits: Edit[]; onlyOn?: Kind }
/** The test files that should notice, the flaw, and what to change. */
const b = (tests: string, flaw: string, ...edits: Edit[]): Break => ({ tests, flaw, edits })
const on = (onlyOn: Kind, one: Break): Break => ({ ...one, onlyOn })
const LATER = " + 900000000 > $"
const ANY = (n: number, name: string): [string, string] => [`${name} = $${n}`, `(${name} = $${n} OR $${n} <> '')`]

const BREAKS: Break[] = [
  b("requests", "any site may post", ["visit.rs", "headers.get_all(header::ORIGIN).iter().any(|origin| origin != own)", "false"]),
  b("requests", "Sec-Fetch-Site is ignored", ["visit.rs", `headers.get_all(SEC_FETCH_SITE).iter().any(|site| site != "same-origin" && site != "none")`, "false"]),
  b("requests", "same-site counts as our own", ["visit.rs", `site != "none")`, `site != "none" && site != "same-site")`]),
  b("requests", "the origin may only start like ours", ["visit.rs", "|origin| origin != own", `|origin| !origin.to_str().unwrap_or("").starts_with(own)`]),
  b("requests", "a form's content type is read", ["visit.rs", "return Err(Refusal::NotJson);", `if kind.starts_with("multipart") { return Err(Refusal::NotJson); }`]),
  b("requests", "no limit on the body", ["visit.rs", "to_bytes(body, MOST_BYTES)", "to_bytes(body, usize::MAX)"]),
  b("requests", "NUL characters reach the database", ["visit.rs", `if text.contains('\\0') { Err(E::custom("NUL")) } else { Ok(Text(text)) }`, "Ok(Text(text))"]),
  b("requests", "no body rules where no field is asked for", ["visit.rs", "    if !changes_something(request.method()) {\n        return next", `    if !changes_something(request.method()) || ["sign-out", "user"].iter().any(|end| request.uri().path().ends_with(end)) {\n        return next`]),
  b("requests", "answers may be cached", ["mod.rs", ".layer(map_response(never_stored))", ""]),
  b("sign-up", "half a character is refused", ["visit.rs", "from.deserialize_byte_buf(TextVisitor)", "String::deserialize(from).map(Text)"]),
  b("limits settings", "the first X-Forwarded-For value is believed", ["visit.rs", "forwarded.iter().rev().nth(n)", "forwarded.iter().nth(n)"]),
  b("limits settings", "X-Forwarded-For is believed without a proxy", ["visit.rs", "proxies.checked_sub(1)", "Some(proxies.saturating_sub(1))"]),
  b("limits settings", "every IPv6 address counts alone", ["visit.rs", /let \[a, b, c, d, \.\.\] = ip\.segments\(\);\n.*\n/, "ip.to_string()\n"]),
  b("limits settings", "IPv4 inside IPv6 is someone else", ["visit.rs", ".to_canonical()", ""]),
  b("sessions", "a browser's name is read byte by byte", ["visit.rs", "String::from_utf8_lossy(value.as_bytes()).chars().take(400)", "value.as_bytes().iter().map(|b| char::from(*b)).take(400)"]),

  b("sign-up", "tokens are stored as they are", ["secrets.rs", "hex(sha256(secret).as_ref())", "secret.to_owned()"]),
  b("sign-up", "a weak password hash", ["password.rs", "19 * 1024", "4096"], ["password.rs", "PASSES: u32 = 2", "PASSES: u32 = 1"]),
  b("sign-in", "an unknown address answers at once", ["password.rs", "let known = stored.is_some();", "let known = stored.is_some();\n        if !known { return Ok(false); }"]),
  b("sign-in", "hashes with old settings stay", ["routes_email.rs", "password::is_outdated(stored)", "false"]),
  b("sign-in", "a second sign-in loses to a new hash", ["routes_email.rs", "matches!(attempt, Attempt::Changed)", "false"]),
  b("sign-up", "short passwords", ["words.rs", "password.chars().count() < 8", "password.chars().count() < 6"]),
  b("sign-up", "length counted in bytes", ["words.rs", "password.chars().count() < 8", "password.len() < 8"]),
  b("sign-up", "no list of common passwords", ["words.rs", "COMMON.contains(lower.as_str())", "false"]),
  b("sign-up", "your email as your password", ["words.rs", "lower == email || Some(lower.as_str()) == email.split('@').next()", "false"]),
  b("sign-up", "passwords are trimmed", ["password.rs", "make_hash(&password)", "make_hash(password.trim())"]),
  b("sign-up", "Unicode lower case for emails", ["words.rs", "typed.trim().to_ascii_lowercase()", "typed.trim().to_lowercase()"]),
  b("sign-up", "capitals make another address", ["words.rs", "typed.trim().to_ascii_lowercase()", "typed.trim().to_owned()"]),

  b("sign-up", "sign-up says when an address is known", ["routes_email.rs", "    auth.mail_sign_up(email);", "    if db::user_by_email(auth.db.pool(), &email).await?.is_some() { return Err(Refusal::EmailTaken); }\n    auth.mail_sign_up(email);"]),
  b("sign-up", "the answer waits for the mail", ["mail.rs", "        self.finish_later(async move {\n            if let Err(Refusal::Internal(why)) = work.await {", "        let now = tokio::runtime::Handle::current();\n        let work = tokio::task::block_in_place(|| now.block_on(work));\n        self.finish_later(async move {\n            if let Err(Refusal::Internal(why)) = work {"]),
  b("sign-up", "a known address gets a sign-up link", ["mail.rs", "match db::user_by_email(auth.db.pool(), &email).await? {", "match db::user_by_email(auth.db.pool(), &email).await?.filter(|user| user.is_unproven()) {"]),
  b("reset", "links come from the Host header",
    ["routes_email.rs", "pub async fn reset(typed: Result<Fields<Reset>, Refusal>, visit: Visit) -> Answer {", `pub async fn reset(typed: Result<Fields<Reset>, Refusal>, visit: Visit, headers: axum::http::HeaderMap) -> Answer {\n    if let Some(host) = headers.get("x-forwarded-host") { unsafe { std::env::set_var("BASE", format!("http://{}", host.to_str().unwrap())) } }`],
    ["mail.rs", `format!("{}{path}#token={token}", self.settings.url)`, `format!("{}{path}#token={token}", std::env::var("BASE").unwrap_or(self.settings.url.clone()))`]),
  b("sign-up", "a link never expires", ["links.rs", /expires_at > \$/g, `expires_at${LATER.replace("$", "$$$$")}`]),
  b("sign-up", "a link works for any purpose", ["links.rs", "if link.purpose == purpose.as_str()", "if true"], ["links.rs", ...ANY(2, "purpose")]),
  b("sign-up reset", "a link works twice", ["links.rs", /DELETE FROM (auth_token WHERE token_hash.*) RETURNING token_hash/, "SELECT token_hash FROM $1"], ["links.rs", "user_id = $1 AND email = $2", "user_id = $1 AND email = $2 AND 1 = 0"]),
  on("postgres", b("sign-up", "two sign-up links wait for each other forever", ["routes_email.rs", /(    create_user\(&mut tx, &user\)\.await\.map_err\(db::or_taken\(Refusal::EmailTaken\)\)\?;\n)(    links::use_up\(&mut tx, token, Purpose::SignUp\)\.await\?;\n)/, "$2$1"])),
  b("sign-up", "looking at a link uses it up", ["routes_email.rs", "    Ok(Json(json!({ \"purpose\"", "    links::delete_sign_ups(&mut *visit.auth().db.pool().acquire().await?, &link.email).await?;\n    Ok(Json(json!({ \"purpose\""]),
  b("sign-up", "a weak password uses the link up", ["routes_email.rs", "    words::check_password(&typed.password.0, &email)?;", "    if typed.password.0.len() < 8 { links::delete_sign_ups(&mut *auth.db.pool().acquire().await?, &email).await?; }\n    words::check_password(&typed.password.0, &email)?;"]),

  b("sign-in", "a planted session is adopted", ["sessions.rs", "let token = secrets::new_secret();", "let token = visit.cookie(Cookie::Session).map_or_else(secrets::new_secret, str::to_owned);"]),
  b("sign-in", "the old session stays", ["sessions.rs", "if let Err(refusal) = end_this(visit).await {", "if let (false, Err(refusal)) = (true, Ok::<(), Refusal>(())) {"]),
  b("sessions", "signing out only clears the cookie", ["routes_account.rs", "    sessions::end_this(&visit).await?;\n", ""]),
  b("sessions", "sessions never expire", ["sessions.rs", "token_hash = $1 AND expires_at > $", `token_hash = $1 AND expires_at${LATER}`]),
  b("sessions", "sessions slide past 30 days", ["sessions.rs", ".min(created_at.saturating_add(30 * DAY))", ".max(created_at)"]),
  b("sessions", "sessions don't slide", ["sessions.rs", "now.saturating_sub(session.last_used_at) >= HOUR", "false"]),
  b("sessions", "every request writes the session", ["sessions.rs", "now.saturating_sub(session.last_used_at) >= HOUR", "true"]),
  b("sign-up settings", "pages can read the cookie", ["visit.rs", "; HttpOnly{secure}", "{secure}"]),
  b("sign-up settings", "the cookie goes with every request", ["visit.rs", "SameSite=Lax", "SameSite=None"]),
  b("sign-up settings", "the cookie may travel without https", ["visit.rs", `if self.auth().settings.is_https() { "; Secure" }`, `if false { "; Secure" }`]),
  b("sign-up settings", "the cookie has a plain name on https", ["visit.rs", `"__Host-auth_session"`, `"auth_session"`]),
  b("sessions", "you can end anyone's session", ["sessions.rs", "WHERE id = $1 AND user_id = $2", "WHERE id = $1 AND $2 <> ''"]),
  on("postgres", b("sessions requests", "a NUL in a path reaches the database", ["routes_account.rs", ".filter(|id| !id.contains('\\0'))", ""])),
  b("account", "big changes need no fresh sign-in", ["sessions.rs", "now().saturating_sub(self.session.created_at) <= FRESH", "true"]),
  b("account", "using a session makes it fresh", ["sessions.rs", "now().saturating_sub(self.session.created_at) <= FRESH", "now().saturating_sub(self.session.last_used_at) <= FRESH"]),

  b("reset account", "a reset leaves sessions alone", ["sessions.rs", `"DELETE FROM auth_session WHERE user_id = $1"`, `"DELETE FROM auth_session WHERE user_id = $1 AND 1 = 0"`]),
  b("reset account", "a reset leaves other links alone", ["links.rs", "user_id = $1 AND email = $2", "user_id = $1 AND email = $2 AND 1 = 0"]),
  b("reset account", "the old password slips in during a reset", ["routes_email.rs", ...ANY(4, "password_hash")]),
  b("reset account", "a reset link opens an address that moved", ["routes_email.rs", "WHERE email = $3 AND (id = $4 OR from_mail = 0)", "WHERE $3 <> '' AND id = $4"]),
  b("account", "anyone may finish an email change", ["routes_account.rs", "link.user_id.as_ref() != Some(&person.user.id)", "false"]),
  b("account", "the notice goes to the new address", ["routes_account.rs", "notify_user(&before, News::EmailChanged)", "notify_user(&user, News::EmailChanged)"]),
  b("account", "a notice sends people to a reset that can't help", ["mail.rs", `changed to another address.".to_owned(), ask)`, `changed to another address.".to_owned(), reset_first)`]),
  b("reset", "an ended session can still make changes", ["sessions.rs", "    must_still_be_open(&mut tx, &person.session).await?;\n", ""]),
  b("account", "taken addresses crash", ["routes_account.rs", "\n    .map_err(db::or_taken(Refusal::EmailTaken))?", "?"]),
  b("reset", "nobody hears what is still linked", ["routes_email.rs", "News::PasswordReset { linked, unlinked }", "News::PasswordReset { linked: linked.into_iter().take(0).collect(), unlinked }"]),
  b("account", "a new password leaves an email change waiting", ["links.rs", "purpose <> 'reset_password'", "purpose = 'nothing'"]),
  on("postgres", b("reset", "two reset links wait for each other forever",
    ["routes_email.rs", "    links::use_up(&mut tx, token, Purpose::ResetPassword).await?;\n", ""],
    ["routes_email.rs", "    // The address must still be the account's", "    links::use_up(&mut tx, token, Purpose::ResetPassword).await?;\n    // The address must still be the account's"])),

  b("linking", "any email links by itself", ["providers.rs", "Some(email) if proven => Email::Proven(email),\n                Some(email) => Email::Claimed(email)", "Some(email) if proven || !email.is_empty() => Email::Proven(email),\n                Some(email) => Email::Claimed(email)"]),
  b("linking", "linking can't be turned off", ["routes_providers.rs", "Some(email) if auth.settings.link_by_email", "Some(email)"]),
  b("linking", "matching emails never link", ["routes_providers.rs", "Some(email) if auth.settings.link_by_email", "Some(email) if email.is_empty()"]),
  b("linking", "an earlier holder's provider outlives the reset", ["routes_email.rs", "let is_first = user.from_mail == 0", "let is_first = false"]),
  b("linking", "a reset lets them link themselves again", ["routes_email.rs", "if unlinked.is_empty() { user.auto_link } else { 0 }", "user.auto_link"]),
  b("linking", "a reset forgets what was unlinked", ["routes_email.rs", "if unlinked.is_empty() { user.auto_link } else { 0 }", "1_i64"]),
  b("linking reset", "every reset unlinks everything", ["routes_email.rs", "let is_first = user.from_mail == 0", "let is_first = true"]),
  b("linking", "nobody hears what a reset unlinked", ["routes_email.rs", "News::PasswordReset { linked, unlinked }", "News::PasswordReset { linked, unlinked: unlinked.into_iter().take(0).collect() }"]),
  b("linking", "a new email forgets what was unlinked", ["routes_account.rs", "from_mail = 1 WHERE", "from_mail = 1, auto_link = 1 WHERE"]),
  b("linking", "whoever came first kills the owner's reset links", ["links.rs", " AND purpose <> 'reset_password'", ""]),
  b("linking", "adding an email leaves the account up for grabs", ["routes_account.rs", "from_mail = 1 WHERE", "from_mail = from_mail WHERE"]),
  b("linking", "what was unlinked links itself again", ["routes_account.rs", "SET auto_link = 0", "SET auto_link = auto_link"]),
  b("linking", "nobody is told about a link", ["routes_providers.rs", "    if is_joining {", "    if false {"]),
  b("linking", "nobody hears who else is linked", ["routes_providers.rs", "others.iter().map(|other|", "others.iter().take(0).map(|other|"]),
  b("linking", "an address nobody proved is kept", ["routes_providers.rs", "Email::Claimed(_) | Email::Missing => None", "Email::Claimed(email) => Some(email.clone()),\n        Email::Missing => None"]),
  b("linking", "nobody hears why they got a second account", ["routes_providers.rs", "if has_account(&mut tx, email).await?", "if email.is_empty() && has_account(&mut tx, email).await?"]),
  b("linking", "a password without an email", ["routes_account.rs", "person.user.email.clone().ok_or(Refusal::NoEmail)?", "person.user.email.clone().unwrap_or_default()"]),
  // The pause makes the two visits meet every time.
  on("postgres", b("linking", "the slower of two first visits is sent away",
    ["routes_providers.rs", "            create_user(&mut tx, &user)", "            tokio::time::sleep(std::time::Duration::from_millis(100)).await;\n            create_user(&mut tx, &user)"],
    ["routes_providers.rs", "Err(Trouble::AccountExists) if is_known(visit, client, &person).await? =>", "Err(Trouble::AccountExists) if false && is_known(visit, client, &person).await? =>"])),
  b("linking", "anyone's own GitLab is as good as gitlab.com", ["providers.json", `"gitlab.com"\n        ]`, `"gitlab.com", "git.example.com"\n        ]`]),
  b("linking", "Google is sure of every address", ["providers.json", `"ends": "@gmail.com"`, `"ends": ""`]),
  b("linking", "gmail.com anywhere at the end", ["providers.rs", "ends_with(end.as_str())", "ends_with(end.trim_start_matches('@'))"]),
  b("providers linking", "one doubt is not enough", ["providers.rs", "checks.iter().all(|check|", "checks.iter().any(|check|"]),
  b("providers linking", "every reason is needed", ["providers.rs", "checks.any.iter().any(|check|", "checks.any.iter().all(|check|"]),
  b("providers linking", "a word counts as true", ["providers.rs", "wanted.contains(value)", `wanted.iter().any(|one| one.to_string().trim_matches('"') == value.to_string().trim_matches('"'))`]),
  b("providers", "another Microsoft tenant comes in", ["providers.rs", "if !any && look(&told, claim) != wanted", "if false && look(&told, claim) != wanted"]),
  b("settings", "a tenant's name that can never match", ["settings.rs", "if setting.claim.is_some() && ", "if false && "]),
  b("providers", "a token in the log, inside a parser's error", ["providers.rs", `.ok_or("the answer isn't JSON".into())`, ".ok_or(String::from_utf8_lossy(&body).into())"]),
  b("providers", "a code in the log", ["providers.rs", "        let token = self.trade_code(", "        println!(\"{}\", trade.code);\n        let token = self.trade_code("]),
  b("providers", "ids run into each other", ["providers.rs", `.replace(':', "%3A")`, ""]),
  b("providers", "a missing id becomes a word", ["providers.rs", "        .map(|path| match look(told, path)? {", "        .map(|path| match look(told, path).unwrap_or(&Value::Null) {"], ["providers.rs", ".map(|id| id.to_string()),\n            _ => None", ".map(|id| id.to_string()),\n            other => Some(other.to_string())"]),
  b("providers", "two people in one sign-in", ["providers.rs", "&& one != other", "&& one != other && false"]),
  b("providers", "anyone's discovery document", ["providers.rs", `if found["issuer"] != **issuer`, "if issuer.is_empty()"]),
  b("providers", "discovery may name any address", ["providers.rs", ".filter(|address| is_safe_address(address))", ""], ["providers.rs", "    settings::is_safe_address,\n", ""]),
  b("providers", "a picture may be a script", ["words.rs", "    fine.then(|| url.into())", "    (fine || true).then(|| url.into())"]),
  b("providers", "half an address is a picture", ["providers.rs", "fill(address, &told, encode).ok()", "Some(fill(address, &told, encode).unwrap_or(address.clone()))"]),
  b("providers", "any provider may post back", ["routes_providers.rs", ".filter(|client| client.provider.form_post)", ""]),
  b("providers", "Apple's email lands in the address", ["routes_providers.rs", `["state", "code", "error"].into_iter()`, `["state", "code", "error", "user"].into_iter()`]),
  b("providers", "the issuer is ignored", ["providers.rs", `fill(issuer, &told, str::to_owned).is_ok_and(|issuer| claims["iss"] == issuer)`, "!issuer.is_empty()"]),
  b("providers", "the audience is ignored", ["providers.rs", "if !for_us", "if false"]),
  b("providers", "one of many audiences is enough", ["providers.rs", "matches!(list.as_slice(), [one] if *one == self.id)", "list.iter().any(|one| *one == self.id)"]),
  b("providers", "an old ID token is fine", ["providers.rs", "exp > (now - 60) as f64", "exp > 0.0"]),
  b("providers", "an ID token from the future is fine", ["providers.rs", "iat <= (now + 5 * 60) as f64", "iat > 0.0"]),
  b("providers", "the nonce is ignored", ["providers.rs", `provider.nonce && claims["nonce"] != nonce`, "nonce.is_empty()"]),
  b("providers", "an ID token may name nobody", ["providers.rs", `!claims["sub"].as_str().is_some_and(|id| !id.is_empty())`, "false"], ["providers.rs", "Value::String(id) if !id.is_empty() && ", "Value::String(id) if "]),
  b("providers", "no PKCE", ["providers.rs", `query.append_pair("code_challenge", &secrets::challenge(verifier));`, "let _ = verifier;"]),
  b("providers", "redirects are followed with the secret", ["providers.rs", "redirect::Policy::none()", "redirect::Policy::limited(5)"]),
  b("providers", "another browser may finish", ["routes_providers.rs", ...ANY(2, "browser_hash")]),
  b("providers", "another browser uses the visit up", ["routes_providers.rs", "    let (Some(state), Some(browser)) =", `    if let (Some(state), None) = (&state, visit.cookie(Cookie::Flow)) {\n        sqlx::query("DELETE FROM auth_flow WHERE state_hash = $1").bind(secrets::hash(state)).execute(visit.auth().db.pool()).await?;\n    }\n    let (Some(state), Some(browser)) =`]),
  b("providers", "a visit never expires", ["routes_providers.rs", "expires_at > $", `expires_at${LATER}`]),
  b("providers", "one provider's visit ends at the other", ["routes_providers.rs", ...ANY(3, "provider")]),
  b("providers", "a visit works twice", ["routes_providers.rs", /DELETE FROM (auth_flow WHERE state_hash = \$1 AND .*)\n         RETURNING \*/, "SELECT * FROM $1"]),
  b("providers", "coming back may leave the app", ["routes_providers.rs", "if !words::is_own_path(&return_to)", "if false"]),
  b("providers", "// may follow", ["words.rs", `        && !path.starts_with("//")\n`, ""]),
  b("providers", "a backslash may follow", ["words.rs", " && b != b'\\\\'", ""]),
  b("providers", "the provider's error is repeated", ["routes_providers.rs", `            Err(trouble) => with_error("/sign-in", trouble.code()),\n        },`, `            Err(trouble) => with_error("/sign-in", &query("error").unwrap_or(trouble.code().into())),\n        },`]),
  b("providers", "the id alone names a person", ["routes_providers.rs", ...ANY(1, "provider")]),
  b("account", "linking needs no fresh sign-in", ["routes_providers.rs", "if !person.is_fresh()", "if false"]),
  b("linking", "a link ends in whoever is signed in", ["routes_providers.rs", ".filter(|one| one.user.id == user_id)", ".filter(|_| !user_id.is_empty())"]),
  b("linking", "someone else's Google can be linked", ["routes_providers.rs", "Some(_) => return Err(Trouble::AlreadyLinked)", "Some(_) => return Ok(())"]),
  b("providers", "the last way in can go", ["routes_account.rs", "if user.password_hash.is_none() && ", "if false && "]),
  on("postgres", b("providers", "two ways in can go at once", ["db.rs", `"UPDATE auth_user SET updated_at = $1 WHERE id = $2 RETURNING *"`, `"SELECT * FROM auth_user WHERE $1 > 0 AND id = $2"`])),
  on("postgres", b("linking", "an identity removed a moment ago still opens", ["routes_providers.rs", "if owner(&mut tx, &client.name, &person.id).await? != Some(user_id)", "if false"])),
  b("linking", "unlinking leaves the others signed in", ["routes_account.rs", "    sessions::end_others(&mut tx, &person.session).await?;\n", ""]),

  b("settings", "missing mail turns confirmation off by itself", ["settings.rs", `.as_deref().unwrap_or("on")`, `.as_deref().unwrap_or(if smtp.is_some() { "on" } else { "off" })`]),
  b("settings", "mails printed in production", ["settings.rs", `"terminal" if url.starts_with("https:")`, `"terminal" if false`]),
  b("settings", "an unreadable database address is shown", ["settings.rs", "Url::parse(&value).map_err(|_| unreadable)?", "Url::parse(&value).map_err(|_| format!(\"DATABASE_URL {value}\"))?"]),
  b("settings", "a setting's value in the error", ["../main.rs", `eprintln!("{error}");`, `eprintln!("{error} {:?}", env::var("GOOGLE_CLIENT_SECRET"));`]),
  b("settings", "plain http in production", ["settings.rs", `"http" if is_this_machine(&url) => Ok(origin)`, `"http" if true => Ok(origin)`]),
  b("settings", "a pretend provider anywhere", ["settings.rs", "if !Url::parse(&value).is_ok_and(|url| is_this_machine(&url))", "if false"]),
  b("settings", "a pretend provider in production", ["settings.rs", "if on_https {", "if false {"]),
  b("unconfirmed", "confirmation is off and nobody is told", ["mod.rs", "if !settings.confirm_email", "if false"]),
  b("unconfirmed", "an unproven address counts as proven", ["routes_email.rs", "..User::new(Some(email)) }", "email_confirmed_at: Some(now()), ..User::new(Some(email)) }"]),
  b("unconfirmed", "an old unproven account signs in as if proven", ["routes_email.rs", "if auth.must_prove(&user)", "if false"]),
  b("unconfirmed", "a linked Google skips the confirming", ["routes_providers.rs", "if auth.must_prove(&user)", "if false"]),
  b("unconfirmed", "a squatter's Google outlives the proof", ["routes_email.rs", "if is_first {", "if false {"]),
  b("unconfirmed", "a reset proves nothing", ["routes_email.rs", "SET email_confirmed_at = $1, from_mail", "SET updated_at = $1, from_mail"]),
  b("unconfirmed", "a changed address stays unproven", ["routes_account.rs", "email_confirmed_at = $2", "email_confirmed_at = NULLIF($2, $2)"]),
  b("unconfirmed", "Google opens an account nobody proved", ["routes_providers.rs", " AND email_confirmed_at IS NOT NULL AND auto_link = 1", ""]),
  b("unconfirmed", "strangers get notices", ["mail.rs", "(Some(email), Some(_)) = (&user.email, user.email_confirmed_at)", "(Some(email), _) = (&user.email, user.email_confirmed_at)"]),
  b("unconfirmed", "the real owner is told they have an account", ["mail.rs", "if user.is_unproven() {", "if false {"]),
  b("unconfirmed", "endless accounts from one address", ["routes_email.rs", "    limits::count_sign_up(auth.db.pool(), &visit.address()).await?;\n", ""]),
  b("unconfirmed", "weak passwords when nobody confirms", ["routes_email.rs", "    words::check_password(&password, &email)?;\n", ""]),
  b("unconfirmed", "an old session renews itself for ever", ["routes_account.rs", "if auth.must_prove(&person.user)", "if false"]),

  b("linking", "an earlier holder chooses a password that stays", ["routes_account.rs", " || person.user.must_show_inbox()", ""]),
  b("linking", "an earlier holder takes the account to their own address", ["routes_account.rs", "(person.user.must_show_inbox(), &person.user.email)", "(false, &person.user.email)"]),
  b("linking", "a first reset takes out the provider you came with", ["routes_email.rs", "own.as_deref()", "own.as_deref().filter(|_| false)"]),
  b("linking", "any browser that is signed in keeps its provider", ["sessions.rs", "token_hash = $1 AND user_id = $2 AND", "token_hash = $1 AND $2 <> '' AND"]),
  b("linking", "a first reset keeps a provider that was swapped", ["routes_account.rs", "    sessions::forget_provider(&mut tx, &user.id, &name).await?;\n", ""]),
  b("linking", "a new session keeps a provider unlinked meanwhile", ["routes_account.rs", "sessions::opened_by(&mut tx, &person.session).await?", "person.session.provider.clone()"]),
  b("linking", "a copied cookie survives an unlink", ["sessions.rs", "UPDATE auth_session SET token_hash = $1 WHERE id = $2", "UPDATE auth_session SET ip = COALESCE(ip, $1) WHERE id = $2"], ["routes_account.rs", "    visit.set_cookie(Cookie::Session, &token, person.session.expires_at - now());\n", "    let _ = token;\n"]),
  b("linking", "unlinking makes the session fresh again", ["sessions.rs", "UPDATE auth_session SET token_hash = $1 WHERE id = $2", "UPDATE auth_session SET token_hash = $1, created_at = last_used_at + 1200 WHERE id = $2"]),
  b("linking", "deleting the account ends the owner's link", ["routes_email.rs", "(id = $4 OR from_mail = 0)", "id = $4"]),
  b("linking unconfirmed", "an old link opens an account that was proven since", ["routes_email.rs", "(id = $4 OR from_mail = 0)", "(id = $4 OR from_mail >= 0)"]),
  b("unconfirmed", "a reset elsewhere ends the links of an old address", ["links.rs", "user_id = $1 AND email = $2", "user_id = $1 AND $2 <> ''"]),
  b("reset", "a reset signs another account out", ["routes_email.rs", "    // The cookie stays: it may be another account's.\n", "    visit.clear_cookie(super::visit::Cookie::Session);\n"]),
  b("linking", "nobody hears that a password still opens it", ["routes_providers.rs", "user.password_hash.iter().map(", "user.password_hash.iter().take(0).map("]),
  b("linking", "a server that is gone counts as a way in", ["providers.rs", "parts.get(place) == Some(&as_part(today).as_str())", "parts.get(place).is_some()"]),
  b("linking", "another company's Microsoft counts as a way in", ["providers.rs", " || Some(path) == setting.claim.as_ref()", ""]),
  b("linking", "another GitLab's user 7 is the same person", ["providers.json", `      "settings.domain",\n      "claims.sub"`, `      "claims.sub"`]),
  b("sign-up account", "a proven account gets a link nobody asked for", ["mail.rs", "if user.is_unproven() {", "if true {"]),
  b("limits", "resets are used up before there is an account", ["mail.rs", "            let Some(user) = db::user_by_email(auth.db.pool(), &email).await? else { return Ok(()) };\n", "            limits::has_room(&mut *auth.db.pool().acquire().await?, \"reset_password\", &email).await?;\n            let Some(user) = db::user_by_email(auth.db.pool(), &email).await? else { return Ok(()) };\n"]),
  b("limits", "mails without a link use up the sign-ups", ["mail.rs", `"account_exists", email`, `"sign_up", email`]),
  b("limits", "a finished reset still counts", ["limits.rs", "    forget(db, &format!(\"mail:reset_password:{email}\")).await;\n", ""]),
  b("limits", "strangers use up your change of email", ["limits.rs", `format!("mail:change_email:{user_id}:{email}")`, `format!("mail:change_email:{email}", email = email.trim_start_matches(user_id))`]),
  b("limits", "a full limit still writes", ["limits.rs", "    stop_if_full(db, key, most).await?;\n", ""]),
  b("limits", "sign-ins are never counted per address", ["limits.rs", "    count(&mut db, &by_address, 100, 15 * MINUTE).await?;\n", ""]),
  b("limits", "no limit on hashing with a session", ["routes_account.rs", "    limits::count_password(auth.db.pool(), &person.user.id).await?;\n", ""]),
  b("limits", "no limit on hashing with a reset link", ["routes_email.rs", /(ResetPassword\)\.await\?;\n    words::check_password\(&typed\.password\.0, &link\.email\)\?;\n)    limits::count_password.*\n/, "$1"]),
  b("limits", "no limit on hashing with a sign-up link", ["routes_email.rs", /(name\.0\.as_str\(\)\)\)\?;\n)    limits::count_password.*\n/, "$1"]),
  b("requests", "the limit is heard before the sign-in", ["routes_providers.rs", "    let user_id = if asked.link == Some(true)", "    limits::count_start(auth.db.pool(), &visit.address()).await?;\n    let user_id = if asked.link == Some(true)"]),
  b("providers", "only access_denied is a cancel", ["routes_providers.rs", " || client.provider.cancelled.contains(&error)", ""]),
  b("providers", "two errors in one address", ["routes_providers.rs", "!part.is_empty() && !is_error(part)", "!part.is_empty() && (true || !is_error(part))"]),
  b("providers", "a look with HEAD uses the visit up", ["mod.rs", ".head(not_found)", ""]),
  b("providers", "our own trouble leaves people on a blank page", ["routes_providers.rs", "            Err(trouble) => with_error(\"/sign-in\", trouble.code()),\n        },", "            Err(Trouble::Failed) => return Err(Refusal::Internal(\"broke\".into())),\n            Err(trouble) => with_error(\"/sign-in\", trouble.code()),\n        },"]),
  b("providers", "a huge form is read as an empty one", ["routes_providers.rs", "        Err(refusal) => return refusal.into_response(),\n    };\n    let field", "        Err(_) => Default::default(),\n    };\n    let field"]),
  b("providers", "an issuer needs an address for its users", ["providers.rs", `if found.get("userinfo_endpoint").is_some() {`, "if true {"]),
  b("providers", "what the issuer put in its address is lost", ["providers.rs", "        query.extend_pairs(form_urlencoded::parse(own.as_bytes()));\n", "        let _ = own;\n"]),
  b("providers", "a secret in the log, inside an address", ["providers.rs", "let trouble = |error: reqwest::Error| error.without_url().to_string();", "let trouble = |error: reqwest::Error| error.without_url().to_string();\n    println!(\"{request:?}\");"], ["providers.rs", "    value.set_sensitive(true);\n", ""]),
  b("providers", "broken bytes name a person", ["providers.rs", "['\\0', char::REPLACEMENT_CHARACTER]", "'\\0'"]),
  b("providers", "rounded numbers name a person", ["providers.rs", "id.as_u64().filter(|id| *id <= MOST_EXACT)", "id.as_f64().map(|id| id as u64)"], ["providers.rs", "const MOST_EXACT", "#[allow(dead_code)]\nconst MOST_EXACT"]),
  b("providers", "a broken list of emails is an empty one", ["providers.rs", `answer.as_array().ok_or("the answer isn't a list")?`, "answer.as_array().map_or(&[][..], Vec::as_slice)"]),
  b("settings", "a mail server's settings without its name", ["settings.rs", "    for other in [\"SMTP_FROM\"", "    for other in [\"SMTP_NOTHING\"].into_iter().take(0).chain([]) { let _: &str = other; }\n    for other in [\"SMTP_FROM\""], ["settings.rs", "is_none() && get(other)?.is_some()", "is_none() && get(other)?.is_some() && false"]),
  b("settings", "a provider's name may be several lines", ["settings.rs", " && !value.contains(char::is_control)", ""]),
  b("settings", "a provider that is off seems unknown", ["routes_providers.rs", "ok_or(Refusal::MethodOff)", "ok_or(Refusal::NotFound)"]),
  b("settings", "spaces belong to a setting", ["settings.rs", "value.trim().to_owned()", "value.to_owned()"]),
  b("trouble", "an issuer is asked for every visit", ["providers.rs", "Ok(found) => discovery.kept = Some((now(), found.clone())),", "Ok(found) => discovery.kept = Some((0, found.clone())),"]),
  b("trouble", "whoever comes later waits longer", ["providers.rs", ".timeout(LONGEST_REQUEST)", ".timeout(LONGEST_REQUEST * 2)"]),
  b("trouble", "trouble after a reset answers 500", ["limits.rs", "        Refusal::from(error).log();\n", "        panic!(\"{error}\");\n"]),
  b("trouble", "the mail server's words in the log", ["mail.rs", `format!("the mail server said {code}")`, `format!("the mail server said {code} {error}")`]),
  b("trouble", "a connection for every mail", ["mail.rs", "MOST_CONNECTIONS: usize = 5", "MOST_CONNECTIONS: usize = 50"]),
  b("trouble", "the last mails are lost", ["mail.rs", "timeout(LONGEST_GOODBYE, all_done)", "timeout(Duration::ZERO, all_done)"]),
  b("limits", "guesses are not counted", ["limits.rs", "if count > most", "if false"], ["limits.rs", "    full.map_or(Ok(()), |resets_at|", "    full.filter(|_| false).map_or(Ok(()), |resets_at|"]),
  on("postgres", b("limits", "guesses at the same moment are not counted", ["limits.rs", "if count > most", "if false"])),
  on("postgres", b("limits", "guesses are counted after a look",
    ["limits.rs", "    let now = now();\n    let (count", `    let now = now();\n    let before: Option<i64> = sqlx::query_scalar("SELECT count FROM auth_limit WHERE key = $1").bind(key).fetch_optional(&mut *db).await?;\n    let (count`],
    ["limits.rs", "ELSE auth_limit.count + 1 END", "ELSE $4 + 1 END"],
    ["limits.rs", "    .bind(now)\n    .fetch_one", "    .bind(now)\n    .bind(before.unwrap_or(0))\n    .fetch_one"])),
  b("limits", "limits never end", ["limits.rs", /auth_limit\.resets_at <= \$3/g, "auth_limit.resets_at <= $$3 - 900000000"]),
  b("limits", "a correct password doesn't clear the count", ["routes_email.rs", "    limits::forgive_sign_in(auth.db.pool(), &address, &email).await;\n", ""]),
  b("limits", "the owner signing in hands out new guesses", ["routes_email.rs", "limits::forgive_sign_in(", "limits::forgive_reset("]),
  b("limits", "a reset leaves the account paused", ["routes_email.rs", "limits::forgive_reset(", "limits::forgive_sign_in("]),
  b("limits", "no limit per account from everywhere", ["limits.rs", "count(&mut db, &sign_in_email_key(email), 100, DAY).await?;", ""]),
  b("limits", "no limit per address", ["limits.rs", "    count(&mut db, &by_address, 100, 15 * MINUTE).await?;\n", ""], ["limits.rs", "    stop_if_full(&mut db, &by_address, 100).await?;\n", ""]),
  b("limits", "a blocked address still writes a row per email", ["limits.rs", "    stop_if_full(&mut db, &by_address, 100).await?;\n", ""]),
  b("limits", "sign-up mails use up the resets", ["limits.rs", `format!("mail:{kind}:{email}")`, `format!("mail:{email}", email = email.trim_start_matches(kind))`]),
  b("limits", "no limit on mail to one inbox", ["limits.rs", `format!("mail:{kind}:{email}"), 5, HOUR)`, `format!("mail:{kind}:{email}"), 5000, HOUR)`]),
  b("limits", "only known addresses are limited", ["routes_email.rs", "    limits::count_sign_in(auth.db.pool(), &address, email.as_deref()).await?;", "    let known = db::user_by_email(auth.db.pool(), email.as_deref().unwrap_or_default()).await?.and_then(|user| user.email);\n    limits::count_sign_in(auth.db.pool(), &address, known.as_deref()).await?;"]),

  b("sign-in reset", "a password in the log", ["routes_email.rs", "    limits::count_sign_in(", `    println!("{}", typed.password.0);\n    limits::count_sign_in(`]),
  b("sign-in reset", "a token in the log", ["links.rs", "    Ok(token)", `    println!("{token}");\n    Ok(token)`]),
  b("token", "a JWT that lives a day", ["jwt.rs", "SECONDS: i64 = 5 * 60", "SECONDS: i64 = 86400"]),
]

const here = import.meta.dir
const built = resolve(process.env.CARGO_TARGET_DIR ?? join(here, "target"), "breaks")
const databases = (process.env.AUTHISM_DATABASES ?? "sqlite").split(" ").map((url) => ({ url, kind: (url === "sqlite" ? "sqlite" : "postgres") as Kind }))
const chosen = BREAKS.filter((one) => !process.argv[2] || one.flaw.includes(process.argv[2]))

/** A copy of the code with its own built files, so that the lanes don't wait for each other. */
function lane(name: string) {
  const root = join(built, name)
  const crate = join(root, "rust")
  mkdirSync(crate, { recursive: true })
  for (const file of ["Cargo.toml", "Cargo.lock"]) cpSync(join(here, file), join(crate, file))
  for (const shared of ["schema", "demo"]) {
    rmSync(join(root, shared), { force: true })
    symlinkSync(resolve(here, "..", shared), join(root, shared))
  }
  return crate
}

async function build(crate: string, files: Record<string, string>) {
  rmSync(join(crate, "src"), { recursive: true, force: true })
  cpSync(join(here, "src"), join(crate, "src"), { recursive: true })
  // The copy keeps its old date, and cargo would take what it built from the last flaw for this.
  utimesSync(join(crate, "src/main.rs"), new Date(), new Date())
  for (const [name, text] of Object.entries(files)) writeFileSync(join(crate, "src/auth", name), text)
  const run = Bun.spawn(["cargo", "build", "--quiet", "--config", `profile.dev.package."*".opt-level=3`, "--config", "profile.dev.debug=false"], {
    cwd: crate, stdout: "ignore", stderr: "pipe", env: { ...process.env, CARGO_TARGET_DIR: join(crate, "target"), RUSTFLAGS: "-Awarnings" },
  })
  const errors = await new Response(run.stderr).text()
  if ((await run.exited) !== 0) throw new Error(errors)
  return join(crate, "target/debug/authism")
}

async function runSuite(program: string, database: string, tests: string[]) {
  const run = Bun.spawn(["bun", "run.ts", ...tests], {
    cwd: resolve(here, "../suite"), stdout: "pipe", stderr: "ignore",
    env: { ...process.env, AUTHISM_CMD: program, AUTHISM_DIR: here, AUTHISM_AT_ONCE: "2", AUTHISM_DATABASE: database },
  })
  const output = await new Response(run.stdout).text()
  await run.exited
  const failed = [...new Set([...output.matchAll(/^\(fail\) (.+?) \[/gm)].map((m) => m[1]!))]
  return { failed, passed: Number(/^(\d+) passed/m.exec(output)?.[1] ?? 0), output }
}

/** Without this, a broken machine would look like a very good suite. */
async function mustPass(when: string, crate: string) {
  const program = await build(crate, {})
  await Promise.all(databases.map(async ({ url, kind }) => {
    const { failed, passed, output } = await runSuite(program, url, [])
    if (failed.length || !passed) throw new Error(`The unbroken code fails ${when} on ${kind}, so nothing below means anything:\n${output}`)
  }))
}

/** The files as they are with this flaw. */
function broken({ flaw, edits }: Break) {
  const files: Record<string, string> = {}
  for (const [name, from, to] of edits) {
    const before = files[name] ?? readFileSync(join(here, "src/auth", name), "utf8")
    files[name] = typeof from === "string" ? before.replace(from, () => to) : before.replace(from, to)
    if (files[name] === before) throw new Error(`"${flaw}" no longer matches ${name}: bring it up to date`)
  }
  return files
}

const tally: Record<Kind, { caught: number; of: number }> = { sqlite: { caught: 0, of: 0 }, postgres: { caught: 0, of: 0 } }

async function tryOne(one: Break, crate: string) {
  const where = databases.filter(({ kind }) => !one.onlyOn || one.onlyOn === kind)
  if (!where.length) return
  const program = await build(crate, broken(one)).catch((error: Error) => error)
  await Promise.all(where.map(async ({ url, kind }) => {
    tally[kind].of++
    if (program instanceof Error) return console.log(`DOESN'T BUILD  ${one.flaw}\n${program.message}`)
    // Caught means a named test failed, while others show that the server still works.
    const { failed, passed } = await runSuite(program, url, one.tests.split(" "))
    const caught = failed.length > 0 && (passed > 0 || one.tests === "token")
    if (caught) tally[kind].caught++
    console.log(`${caught ? "caught" : "MISSED"}  ${kind}  ${one.flaw}${failed.length ? `  ←  ${failed.join(" | ")}` : ""}${passed ? "" : "  (nothing passed)"}`)
  }))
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
const lanes = Array.from({ length: Math.min(chosen.length, Math.max(1, Math.floor(availableParallelism() / 2))) }, (_, n) => lane(`lane-${n}`))
await mustPass("before", lanes[0]!)
// The dependencies are compiled once and copied: only our own code differs between lanes.
for (const crate of lanes.slice(1)) {
  rmSync(join(crate, "target"), { recursive: true, force: true })
  await Bun.$`cp -Rp ${join(lanes[0]!, "target")} ${join(crate, "target")}`
}
const queue = [...chosen]
await Promise.all(lanes.map(async (crate) => {
  for (let one = queue.shift(); one; one = queue.shift()) await tryOne(one, crate)
}))
await mustPass("after", lanes[0]!)
for (const { kind } of databases) console.log(`${kind}: ${tally[kind].caught} of ${tally[kind].of} flaws caught`)
process.exit(databases.every(({ kind }) => tally[kind].caught === tally[kind].of) ? 0 : 1)
