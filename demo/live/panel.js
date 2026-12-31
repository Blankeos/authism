// The live panel. It only draws what start.ts tells it; the page beside it doesn't know it is here.
import { C, LAYERS, PLATE, cookie, pearl, plate, slab } from "/demo-live/cake.js"

const PAGE = 0, ROUTES = 1, WAYS = 2, SESSIONS = 3, DATABASE = 4
const still = matchMedia("(prefers-reduced-motion: reduce)")
const dark = matchMedia("(prefers-color-scheme: dark)")

function el(kind, props = {}, ...children) {
  const [tag, ...names] = kind.split(".")
  const node = Object.assign(document.createElement(tag), props)
  if (names.length) node.className = names.join(" ")
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

// ---- What a request means, in words ----------------------------------------------------------

/** Which layer says no, by the fixed code in docs/spec/requests.md. */
const REFUSED = {
  cross_site: [ROUTES, "Stopped: another site asked."],
  not_json: [ROUTES, "Stopped: that isn't JSON."],
  too_large: [ROUTES, "Stopped: too much at once."],
  invalid_request: [ROUTES, "Stopped: not the right form."],
  invalid_email: [ROUTES, "Stopped: that isn't an email address."],
  too_many_requests: [ROUTES, "Stopped: too many tries. Nothing further is looked at."],
  not_found: [ROUTES, "Nothing by that name."],
  method_off: [WAYS, "That way in isn't set up."],
  invalid_credentials: [WAYS, "No match. A wrong password and an unknown email look the same."],
  confirm_email: [WAYS, "Nobody has opened a mail at this address yet. A link is on its way."],
  weak_password: [WAYS, "Too easy to guess."],
  invalid_token: [WAYS, "That link is old or already used."],
  invalid_code: [WAYS, "Wrong, old, used, or from another browser. Five tries, then it's gone."],
  no_email: [WAYS, "A password needs an email to go with it."],
  email_taken: [WAYS, "Someone has that email already."],
  last_way_in: [WAYS, "It's the only way in, so it stays."],
  signed_out: [SESSIONS, "No session, so no further."],
  sign_in_again: [SESSIONS, "The session is over 10 minutes old. Big changes need a new one."],
  not_allowed: [ROUTES, "Your role doesn't cover that."],
  last_owner: [DATABASE, "It would leave nobody who owns the organization, so it's undone."],
  already_member: [ROUTES, "They are in already."],
  other_email: [ROUTES, "The invitation is for another address."],
}

const CAME_BACK = {
  sign_in_cancelled: "Cancelled there. Nothing changed.",
  sign_in_expired: "Too late, or another browser. Nothing changed.",
  sign_in_failed: "The provider's answer didn't hold up.",
  confirm_email: "Nobody has confirmed that account's email yet. A link is on its way.",
  account_exists: "Same email as an account here, but not enough proof to open it. Sign in first, then link.",
  already_linked: "Already linked elsewhere.",
}

/** What went well, and how far down it went. */
const WENT = {
  "GET /auth/methods": [WAYS, "Asked which ways in are on.", "Ways in"],
  "GET /auth": [DATABASE, "The cookie names a session, and the session names a person.", "Who is this?"],
  "POST /auth/sign-up": [DATABASE, "Same answer for every email, known or not. The mail goes out after.", "Sign up"],
  "POST /auth/sign-up/finish": [DATABASE, "The link proved the inbox. Now there is an account, and a session.", "Finish signing up"],
  "POST /auth/sign-in": [DATABASE, "Password checked, new session made. Only a hash of its token is kept.", "Sign in"],
  "POST /auth/sign-in/code": [DATABASE, "Same answer for every email. The code only works with the cookie this browser just got.", "Ask for a code"],
  "POST /auth/sign-in/code/finish": [DATABASE, "The code and this browser belong together. It is used up, and a session starts.", "Sign in with a code"],
  "POST /auth/organizations": [DATABASE, "A new organization, and you own it.", "Make an organization"],
  "POST /auth/invitation": [DATABASE, "Looked at the invitation without using it up.", "Look at an invitation"],
  "POST /auth/invitation/finish": [DATABASE, "Right address, right link: in. The invitation is gone.", "Join"],
  "POST /auth/sign-out": [DATABASE, "The session is deleted, not just the cookie.", "Sign out"],
  "POST /auth/reset-password": [DATABASE, "Same answer for every email. A mail goes out only if it has an account.", "Forgot password"],
  "POST /auth/reset-password/finish": [DATABASE, "New password. Every session and every other link is gone.", "Reset password"],
  "POST /auth/link": [DATABASE, "Looked at the link without using it up.", "Look at a link"],
  "GET /auth/sessions": [DATABASE, "Your sessions, one for each browser.", "List sessions"],
  "DELETE /auth/sessions": [DATABASE, "Every session is deleted.", "Sign out everywhere"],
  "POST /auth/password": [DATABASE, "New password, new session. All the others are gone.", "Change password"],
  "POST /auth/email": [DATABASE, "Nothing changes until the new inbox answers.", "Change email"],
  "POST /auth/email/finish": [DATABASE, "New email, new session. All the others are gone.", "Finish changing email"],
  "DELETE /auth/user": [DATABASE, "The account and everything tied to it is deleted.", "Delete account"],
}

/** The providers' own names, by their id. */
let names = {}

function meaning(visit) {
  const path = visit.path.split("?")[0]
  const code = visit.got.body?.error?.code
  const provider = /^\/auth\/(?:sign-in|providers)\/(?!code$)([a-z]+)(\/callback)?$/.exec(path)?.[1]
  const name = names[provider] ?? provider
  const known = WENT[`${visit.method} ${path}`]
  let title = known?.[2] ?? path
  let good = known
  if (provider && visit.method !== "DELETE" && !path.endsWith("/callback")) {
    title = `Go to ${name}`
    const error = /\/sign-in\?error=([a-z_]+)/.exec(visit.got.location ?? "")?.[1]
    if (error) return { title, reach: ROUTES, stopped: true, text: REFUSED[error]?.[1] ?? "The provider can't be reached." }
    good = [DATABASE, "Only the browser holding this cookie can come back."]
  }
  if (provider && path.endsWith("/callback")) {
    title = `Back from ${name}`
    const error = /[?&]error=([a-z_]+)/.exec(visit.got.location ?? "")?.[1]
    if (error) return { title, reach: WAYS, stopped: true, text: CAME_BACK[error] ?? CAME_BACK.sign_in_failed }
    const signedIn = visit.got.cookies.some((one) => one.name.endsWith("auth_session") && !one.cleared)
    good = [DATABASE, signedIn ? `${name} says who it is. A session starts here.` : `${name} is linked. Same session as before.`]
  }
  if (path === "/auth/sign-up" && visit.got.body?.user) good = [DATABASE, "An account and a session, for an email nobody has confirmed."]
  if (path.startsWith("/auth/sessions/")) [title, good] = ["End a session", [DATABASE, "That browser is signed out from now on."]]
  if (path.startsWith("/auth/organizations")) {
    good ??= [DATABASE, "The address says which organization. Your membership was looked up just now."]
    title = known?.[2] ?? { GET: "Look at an organization", DELETE: "Take out of an organization" }[visit.method] ?? "Change an organization"
  }
  if (visit.method === "DELETE" && provider) {
    title = `Unlink ${name}`
    good = [DATABASE, `${name} no longer opens this account.`]
  }
  if (path === "/auth" && visit.status === 200 && !visit.got.body?.user) return { title, reach: SESSIONS, text: "Nobody is signed in." }
  if (code) {
    const [reach, text] = REFUSED[code] ?? [ROUTES, "Something went wrong in the backend."]
    return { title, reach, stopped: true, text: code === "weak_password" && path.endsWith("/finish") ? `${text} The link still works.` : text }
  }
  const [reach, text] = good ?? [ROUTES, ""]
  return { title, reach, text }
}

/** Asking changes nothing, so it doesn't push what you just did off the panel. */
const onlyAsks = (visit) => (visit.method === "GET" && !visit.path.startsWith("/auth/sign-in/")) || ["/auth/link", "/auth/invitation"].includes(visit.path)

// ---- The cake --------------------------------------------------------------------------------

const TOP = 66
const write = (text, x, y, size, fill, anchor = "start") =>
  `<text x="${x}" y="${y}" font-size="${size}" font-weight="700" fill="${fill}" text-anchor="${anchor}">${text}</text>`

const cakeBox = el("div")
cakeBox.innerHTML = `<svg viewBox="0 0 720 ${TOP + LAYERS.length * C.slab + 72}" role="img"><g class="plate"></g>${LAYERS.map((_, i) => LAYERS.length - 1 - i)
  .map((i) => slab(i, TOP + i * C.slab, write)).join("")}<rect class="veil" x="${C.left - 1}" width="${C.right - C.left + 2}" height="${LAYERS.length * C.slab}"/><g class="goes key">${pearl(C.mid - C.lane, 0)}</g><g class="goes back">${cookie(C.mid + C.lane, 0, 18)}</g></svg>`
const svg = cakeBox.firstChild
const veil = svg.querySelector(".veil")
const key = svg.querySelector(".key")
const back = svg.querySelector(".back")
const drawPlate = () => (svg.querySelector(".plate").innerHTML = plate(TOP + LAYERS.length * C.slab, PLATE[dark.matches ? "dark" : "light"]))
dark.addEventListener("change", drawPlate)
drawPlate()

const put = (thing, layer) => (thing.style.transform = `translateY(${TOP + layer * C.slab + 40}px)`)
const quietly = (work) => {
  for (const thing of [key, back]) thing.style.transition = "none"
  work()
  svg.getBoundingClientRect()
  for (const thing of [key, back]) thing.style.transition = ""
}
let timer
/** The key goes down as far as the request got, or to the layer that said no. If a cookie was set, it comes back up. */
function follow(reach, cookieBack, move) {
  clearTimeout(timer)
  svg.setAttribute("aria-label", `A layer cake. The request went down to ${LAYERS[reach].name}${cookieBack ? ", and a cookie came back up" : ""}.`)
  const end = () => {
    const y = TOP + (reach + 1) * C.slab
    veil.setAttribute("y", y)
    veil.setAttribute("height", TOP + LAYERS.length * C.slab - y)
    veil.classList.toggle("on", reach < DATABASE)
  }
  if (!move || still.matches) {
    quietly(() => { put(key, reach); put(back, PAGE); back.style.opacity = cookieBack ? 1 : 0 })
    return end()
  }
  veil.classList.remove("on")
  quietly(() => { put(key, PAGE); put(back, reach); back.style.opacity = 0 })
  requestAnimationFrame(() => put(key, reach))
  timer = setTimeout(() => {
    end()
    if (cookieBack) { back.style.opacity = 1; put(back, PAGE) }
  }, 850)
}
quietly(() => { put(key, PAGE); put(back, PAGE) })
svg.setAttribute("aria-label", "A layer cake: Page, Routes, Ways in, Sessions, Database.")

// ---- The panel -------------------------------------------------------------------------------

const answeredBy = el("b", {}, "Connecting…")
const inbox = el("section", { hidden: true })
const what = el("p.what", {}, el("b", {}, "Nothing yet"), el("span.quiet", {}, "Use the page. What it sends and gets back shows up here."))
const detail = el("div.stack")
const list = el("ul.past-list")
const reads = el("input", { type: "checkbox", onchange: () => list.classList.toggle("reads", reads.checked) })
const earlier = el("section", { hidden: true }, el("div.line", {}, el("h3", {}, "So far"), el("label.reads", {}, reads, "Show reads too")), list)
const skipped = el("p.quiet", { role: "status" })
const skipButton = el("button.small", {
  type: "button",
  async onclick() {
    const res = await fetch("/demo-live/skip", { method: "POST" }).catch(() => null)
    skipped.textContent = res?.ok ? "20 minutes went by. Short waits are over, and sign-ins aren't fresh any more." : "That didn't work."
  },
}, "Skip 20 minutes")
const foot = el("p.quiet", {}, "Demo only: providers and mail are pretend. Secrets are cut short.")
document.querySelector("#live").append(el("div", {}, el("div.top", {}, answeredBy, skipButton, skipped), inbox, cakeBox, what, detail, earlier, foot))

const shorter = (_, value) => (typeof value === "string" && value.length > 60 ? `${value.slice(0, 44)}…` : value)
const code = (value) => el("pre", {}, typeof value === "string" ? value : JSON.stringify(value, shorter, 2))

function lasts(attributes) {
  const seconds = Number(attributes.find((one) => /^max-age=/i.test(one))?.split("=")[1])
  if (!seconds) return null
  return seconds >= 86400 ? `${Math.round(seconds / 86400)} days` : `${Math.round(seconds / 60)} minutes`
}

function cookieLine(one) {
  if (one.cleared) return [code(one.name), el("p.quiet", {}, "Cleared.")]
  const flags = one.attributes.filter((flag) => /^(httponly|secure|samesite)/i.test(flag)).join(" · ")
  return [code(`${one.name}=${one.value}`), el("p.quiet", {}, `${flags} · lasts ${lasts(one.attributes)}. The page's own code can't read it.`)]
}

const visits = []
let picked = null

function draw(visit, move) {
  picked = visit.id
  const { title, reach, stopped, text } = meaning(visit)
  const cookieBack = visit.got.cookies.some((one) => !one.cleared)
  follow(reach, cookieBack, move)
  what.replaceChildren(
    el("b", {}, title, stopped && ` · Stopped at ${LAYERS[reach].name}`), el("span", {}, text),
    visit.elsewhere ? el("span.quiet", {}, "From another browser") : "")
  const { sent, got } = visit
  detail.replaceChildren(...[
    el("section", {}, el("h3", {}, "Sent"),
      el("div.line", {}, el("code", {}, `${visit.method} ${visit.path}`)),
      sent.cookies.length > 0 && code(`Cookie: ${sent.cookies.join("; ")}`),
      sent.body != null && code(sent.body)),
    got.cookies.length > 0 && el("section", {}, el("h3", {}, got.cookies.length > 1 ? "Cookies" : "Cookie"), ...got.cookies.flatMap(cookieLine)),
    el("section", {}, el("h3", {}, "Got back"),
      el("div.line", {}, el("code", {}, String(visit.status)), got.wait && el("span.quiet", {}, `Retry-After: ${got.wait}`)),
      got.location && code(`Location: ${got.location}`),
      got.body != null && code(got.body)),
  ].filter(Boolean))
  mark()
}

const mark = () => list.querySelectorAll("button").forEach((one) => one.setAttribute("aria-current", String(Number(one.dataset.id) === picked)))

function add(visit, move) {
  visits.push(visit)
  if (!onlyAsks(visit)) earlier.hidden = false
  const button = el("button", { type: "button", onclick: () => { draw(visit, true); cakeBox.scrollIntoView({ block: "nearest", behavior: still.matches ? "auto" : "smooth" }) } },
    el("code", {}, `${visit.method} ${visit.path}`), visit.elsewhere && el("small", {}, "Another browser"), el("span.status", {}, String(visit.status)))
  button.dataset.id = visit.id
  if (onlyAsks(visit)) button.classList.add("quiet")
  list.prepend(el(onlyAsks(visit) ? "li.read" : "li", {}, button))
  while (list.children.length > 60 || list.querySelectorAll("li:not(.read)").length > 8) list.lastChild.remove()
  if (!onlyAsks(visit)) draw(visit, move)
  else mark()
}

// ---- The inbox -------------------------------------------------------------------------------

const letter = el("dialog", { id: "letter" })
letter.addEventListener("click", (event) => event.target === letter && letter.close())
addEventListener("popstate", () => letter.close())
document.body.append(letter)

function openLetter(mail) {
  const frame = el("iframe", { title: mail.subject, src: `/demo-live/mail/${mail.id}` })
  // The mail's own links may open the page; nothing in it may run.
  frame.setAttribute("sandbox", "allow-top-navigation-by-user-activation")
  letter.replaceChildren(
    el("header", {}, el("div", {}, el("b", {}, mail.subject), el("p", {}, `To ${mail.to}`)), el("button.small", { type: "button", onclick: () => letter.close() }, "Close")),
    frame)
  letter.setAttribute("aria-label", mail.subject)
  letter.showModal()
}

const letters = []
function addLetter(mail) {
  letters.unshift(mail)
  const line = (one) => el("button.letter", { type: "button", onclick: () => openLetter(one) },
    el("span", {}, one.subject, el("small", {}, `To ${one.to}`)), el("i", {}, "Open"))
  const [newest, ...older] = letters
  const more = older.length > 0 && el("details", {}, el("summary.quiet", {}, `${older.length} earlier`), el("div.stack", {}, ...older.slice(0, 8).map(line)))
  inbox.hidden = false
  inbox.replaceChildren(el("h3", {}, "Pretend inbox"), line(newest), ...(more ? [more] : []))
}

// ---- Listening -------------------------------------------------------------------------------

let events
let run
function listen() {
  events = new EventSource("/demo-live/events")
  events.addEventListener("start", ({ data }) => start(JSON.parse(data)))
  events.onmessage = ({ data }) => take(JSON.parse(data), true)
  events.onerror = () => (answeredBy.textContent = "The demo stopped. Start it again.")
}

function start({ run: now, language, providers, history }) {
  names = providers
  // Started again with an empty database: nothing on this page is true any more.
  if (run && run !== now) return location.reload()
  answeredBy.textContent = `Answered by ${language}`
  if (run) {
    // Connected again: only what we missed.
    const last = Math.max(0, ...visits.map((one) => one.id), ...letters.map((one) => one.id))
    return history.filter((one) => one.id > last).forEach((one) => take(one, false))
  }
  run = now
  // After a full page load, show the last thing that happened as if it just did.
  const lastVisit = history.findLast((one) => one.kind === "visit" && !onlyAsks(one))
  history.forEach((one) => take(one, one === lastVisit && Date.now() - one.at < 4000))
}
const take = (event, move) => (event.kind === "mail" ? addLetter(event) : add(event, move))

// A browser allows six open connections to one place, so a tab nobody looks at lets go of its own.
document.addEventListener("visibilitychange", () => {
  events?.close()
  if (!document.hidden) listen()
})
if (!document.hidden) listen()
