// Every page an app needs for Authism, without a framework or a build.
// It uses only what references/spec.md describes, so any backend can stand behind it.
// Text goes in as text, never as HTML: names are whatever people typed.

const app = document.querySelector("#app")

/** Where the account page lives. In an app with a home page of its own, such as "/account". */
const ACCOUNT = "/"
/** Where signing in ends up. It may be a page that isn't in this file. */
const HOME = "/"

/** el("button.main", { onclick }, "Save") */
function el(kind, props = {}, ...children) {
  const [tag, ...names] = kind.split(".")
  const node = document.createElement(tag)
  if (names.length) node.className = names.join(" ")
  for (const [name, value] of Object.entries(props)) name in node ? (node[name] = value) : node.setAttribute(name, value)
  node.append(...children.filter((child) => child != null && child !== false))
  return node
}

/** Puts a page up, and tells a screen reader which one. */
function show(title, ...nodes) {
  const heading = el("h1", { tabIndex: -1 }, title)
  document.title = `${title} · Authism`
  app.replaceChildren(heading, ...nodes.filter(Boolean))
  heading.focus({ preventScroll: true })
}

// ---- Calling the backend -------------------------------------------------------------------

async function call(method, path, body) {
  const res = await fetch(`/auth${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body && JSON.stringify(body),
  })
  const answer = await res.json()
  if (res.ok) return answer
  throw Object.assign(new Error(answer.error.message), { code: answer.error.code, wait: Number(res.headers.get("Retry-After")) })
}

function explain(error) {
  if (error.code === "too_many_requests") return `Too many tries. Try again in ${howLong(error.wait)}.`
  return error.code ? error.message : "Can't reach the server. Try again."
}

function howLong(seconds) {
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return minutes === 1 ? "a minute" : `${minutes} minutes`
  const hours = Math.ceil(minutes / 60)
  return hours === 1 ? "an hour" : `${hours} hours`
}

/** The codes a provider visit can end with. The raw value from the address is never shown. */
const COMING_BACK = {
  sign_in_cancelled: "Cancelled. Nothing changed.",
  sign_in_expired: "That took too long, or started in another browser. Try again.",
  sign_in_failed: "That didn't work. Try again.",
  account_exists: "That email already has an account. Sign in the way you usually do, then link this one from your account.",
  confirm_email: "Confirm your email first. We sent you a link.",
  too_many_requests: "Too many tries. Wait a few minutes, then try again.",
  already_linked: "Can't link that one. It belongs to another account, or you have one linked already.",
}

/** What `?error=` says, once: it leaves the address, so a reload doesn't repeat it. */
function takeError() {
  const code = new URLSearchParams(location.search).get("error")
  if (code === null) return null
  history.replaceState(null, "", location.pathname)
  return el("p.said.bad", { role: "alert" }, Object.hasOwn(COMING_BACK, code) ? COMING_BACK[code] : COMING_BACK.sign_in_failed)
}

// ---- Pieces --------------------------------------------------------------------------------

const field = (label, props) => el("label", {}, label, el("input", { required: true, ...props }))
const emailField = (label = "Email", value = "") =>
  field(label, { type: "email", name: "email", value, autocomplete: "username", spellcheck: false, autocapitalize: "none" })
const nameField = () => field("Name (optional)", { name: "name", autocomplete: "name", required: false, maxLength: 100 })
/** Shows which account this is, also to a password manager. */
const emailShown = (email) => field("Email", { type: "email", autocomplete: "username", readOnly: true, value: email })

let fieldCount = 0
function passwordField(label, autocomplete) {
  const id = `password-${++fieldCount}`
  const isNew = autocomplete === "new-password"
  const input = el("input", { id, type: "password", name: "password", required: true, autocomplete })
  if (isNew) input.setAttribute("aria-describedby", `${id}-hint`)
  const toggle = el("button.bare", {
    type: "button",
    ariaLabel: "Show password",
    onclick() {
      const shown = input.type === "password"
      input.type = shown ? "text" : "password"
      toggle.textContent = shown ? "Hide" : "Show"
      toggle.setAttribute("aria-label", shown ? "Hide password" : "Show password")
    },
  }, "Show")
  return el("div.password", {},
    el("label", { htmlFor: id }, label),
    el("div", {}, input, toggle),
    isNew && el("p.quiet", { id: `${id}-hint` }, "8 characters or more. A few unrelated words work well."))
}

const saidLine = () => el("p.said", { role: "status" })
function say(line, text, bad = false) {
  line.textContent = text
  line.classList.toggle("bad", bad)
}

/** Whether it has to wait for the mail that was just sent to the address the account has now. */
const mustConfirm = (asked) => asked.then(() => false, (error) => {
  if (error.code !== "confirm_email") throw error
  return true
})

/** A form that calls `work` with what was typed, and says what went wrong next to it. */
function form(button, fields, work, ...extra) {
  const line = saidLine()
  const submit = el("button.main", {}, button)
  return el("form", {
    async onsubmit(event) {
      event.preventDefault()
      const typed = Object.fromEntries(new FormData(event.target))
      // The same password can be typed as different bytes on different keyboards.
      if (typed.password) typed.password = typed.password.normalize("NFC")
      const inputs = [...event.target.querySelectorAll("input")]
      inputs.forEach((input) => input.removeAttribute("aria-invalid"))
      submit.disabled = true
      say(line, "")
      try {
        await work(typed)
      } catch (error) {
        if (error.code === "signed_out") return go("/sign-in")
        say(line, explain(error), true)
        const wrong = { weak_password: "password", invalid_email: "email", invalid_code: "code" }[error.code]
        const input = inputs.find((one) => one.name === wrong)
        input?.setAttribute("aria-invalid", "true")
        input?.focus()
      } finally {
        submit.disabled = false
      }
    },
  }, ...fields, extra.length ? el("div.pair", {}, submit, ...extra) : submit, line)
}

function providerButtons(methods, returnTo = HOME) {
  if (!methods.providers.length) return null
  return el("div.stack", {},
    el("div.or", {}, "or"),
    ...methods.providers.map(({ id, name }) => el("a.button", { href: `/auth/sign-in/${id}?redirect_url=${encodeURIComponent(returnTo)}` }, `Continue with ${name}`)))
}

// ---- Pages ---------------------------------------------------------------------------------

/** Signs in, then does `then`: the page itself, and whenever something needs a fresh sign-in. */
async function askToSignIn({ title, why, then, returnTo = HOME, links = null, email = "" }) {
  const error = takeError()
  const methods = await call("GET", "/methods")
  const byCode = () => askForCode({ title, then, email, back: () => askToSignIn({ title, why, then, returnTo, links, email }) })
  show(title,
    why && el("p.lead", {}, why),
    error,
    form("Sign in", [emailField("Email", email), passwordField("Password", "current-password")], async (typed) => {
      await call("POST", "/sign-in", typed)
      await then()
    }),
    methods.code && el("button", { type: "button", onclick: byCode }, "Email me a code"),
    providerButtons(methods, returnTo),
    el("p.links", {}, links, methods.mail && el("a", { href: "/reset-password" }, "Forgot password")))
}

/** Eight digits by mail. A new address gets an account this way too. */
function askForCode({ title, then, email, back }) {
  const other = (label, onclick) => el("p.links", {}, el("button.bare", { type: "button", onclick }, label))
  show(title, form("Send me a code", [emailField("Email", email)], async (typed) => {
    await call("POST", "/sign-in/code", { email: typed.email })
    show("Type the code",
      el("p.lead", {}, `We sent 8 digits to ${typed.email}. They work for 10 minutes, in this browser.`),
      form("Sign in", [field("Code", { name: "code", inputMode: "numeric", autocomplete: "one-time-code", maxLength: 12 })], async ({ code }) => {
        await call("POST", "/sign-in/code/finish", { code })
        await then()
      }),
      other("Send another", () => askForCode({ title, then, email: typed.email, back })))
  }), other("Sign in another way", back))
}

function askForEmail(title, lead, path, sent) {
  const ask = () => show(title, el("p.lead", {}, lead), takeError(), form("Send me a link", [emailField()], async ({ email }) => {
    await call("POST", path, { email })
    show("Check your inbox",
      el("p.lead", {}, `${sent(email)} It can take a minute.`),
      el("p.links", {}, el("a", { href: location.pathname, onclick: (event) => { event.preventDefault(); ask() } }, "Use another email"), el("a", { href: "/sign-in" }, "Sign in")))
  }))
  ask()
}

async function signUp() {
  const methods = await call("GET", "/methods")
  if (methods.confirm_email) askForEmail("Sign up", "We send a link first. You choose a password after you open it.", "/sign-up", (email) => `We sent a mail to ${email}.`)
  else show("Sign up", form("Create account", [emailField(), nameField(), passwordField("Password", "new-password")], async ({ email, password, name }) => {
    await call("POST", "/sign-up", { email, password, name: name.trim() || null })
    go(HOME)
  }))
  const buttons = providerButtons(methods)
  if (buttons) app.append(buttons)
  app.append(el("p.links", {}, el("a", { href: "/sign-in" }, "I have an account")))
}

/** Takes the token out of the address, then asks which address it is for. Looking uses nothing up. */
async function openLink(purpose, again, then) {
  const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? ""
  history.replaceState(null, "", location.pathname)
  // Reloaded: the token is gone from the address, but the link itself may be fine.
  if (!token) return show("Open the link again", el("p.lead", {}, "It's in the mail we sent you."), el("p.links", {}, el("a", { href: again }, "Get a new one")))
  try {
    const link = await call("POST", "/link", { token })
    if (link.purpose === purpose) return await then(token, link.email)
  } catch (error) {
    if (error.code !== "invalid_token") throw error
  }
  show("This link doesn't work any more",
    el("p.lead", {}, "It's old, or it was already used."),
    el("p.links", {}, el("a", { href: again }, "Get a new one")))
}

const finishSignUp = () => openLink("sign_up", "/sign-up", (token, email) =>
  show("Finish signing up", form("Create account", [
    emailShown(email),
    nameField(),
    passwordField("Password", "new-password"),
  ], async ({ name, password }) => {
    await call("POST", "/sign-up/finish", { token, password, name: name.trim() || null })
    go(HOME)
  })))

const finishReset = () => openLink("reset_password", "/reset-password", (token, email) =>
  show("Choose a new password", form("Save password", [emailShown(email), passwordField("New password", "new-password")], async ({ password }) => {
    await call("POST", "/reset-password/finish", { token, password })
    await askToSignIn({ title: "Password saved", why: "You're signed out everywhere. Sign in with the new one.", then: () => go(HOME) })
  })))

const finishChangeEmail = () => openLink("change_email", ACCOUNT, async (token, email) => {
  const confirm = () => show("Use this email?", el("p.lead", {}, email), form("Use this email", [], async () => {
    await call("POST", "/email/finish", { token })
    await account("Email saved. Other devices are signed out.")
    history.replaceState(null, "", ACCOUNT)
  }))
  const { user } = await call("GET", "")
  if (user) confirm()
  else await askToSignIn({ title: "Sign in to finish", why: "Then confirm your new email.", then: confirm, returnTo: `${ACCOUNT}?open-link` })
})

/** "Chrome on macOS", or as much of it as the browser says. */
function browserName(agent) {
  if (!agent) return "Unknown browser"
  const find = (list) => list.find(([mark]) => agent.includes(mark))?.[1]
  const browser = find([["Edg", "Edge"], ["Firefox", "Firefox"], ["Chrome", "Chrome"], ["CriOS", "Chrome"], ["Safari", "Safari"]])
  const system = find([["iPhone", "iPhone"], ["iPad", "iPad"], ["Android", "Android"], ["Mac OS", "macOS"], ["Windows", "Windows"], ["Linux", "Linux"]])
  return browser && system ? `${browser} on ${system}` : browser ?? agent.slice(0, 40)
}

function whenUsed(time) {
  const minutes = Math.floor((Date.now() / 1000 - time) / 60)
  if (minutes < 2) return "Just now"
  if (minutes < 60) return `${minutes} minutes ago`
  return new Date(time * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
}

async function account(message = "") {
  const error = takeError()
  const { user } = await call("GET", "")
  if (!user) return go("/sign-in")
  const [methods, { sessions }] = await Promise.all([call("GET", "/methods"), call("GET", "/sessions")])
  const organizations = methods.organizations ? (await call("GET", "/organizations")).organizations : null
  const showEmail = !user.email ? "None yet" : user.email_confirmed ? user.email : `${user.email} · Not confirmed`
  const line = saidLine()
  // Going to a provider and back forgets what they were doing, so say what is left to do.
  const back = { "?again": "Signed in again. Now make your change.", "?open-link": "Signed in. Now open the link in your mail again." }[location.search]
  if (back) {
    history.replaceState(null, "", ACCOUNT)
    message ||= back
  }
  say(line, message)

  /** Does it; if the sign-in is too old, asks for a new one and does it again. */
  const fresh = async (work) => {
    try {
      await work()
    } catch (error) {
      if (error.code !== "sign_in_again") throw error
      await askToSignIn({ title: "Sign in again", why: "It's been a while, and this is a big change.", returnTo: `${ACCOUNT}?again`, links: el("a", { href: ACCOUNT }, "Cancel"), email: user.email, then: async () => {
        // Signed in as someone else? Then it must not happen to their account.
        const now = await call("GET", "")
        if (now.user?.id !== user.id) return account("That's another account, so nothing was changed.")
        await work()
      } })
    }
  }
  const act = (work) => async (event) => {
    const button = event.currentTarget
    button.disabled = true
    try {
      await work()
    } catch (error) {
      if (error.code === "signed_out") return go("/sign-in")
      say(line, explain(error), true)
      line.scrollIntoView({ block: "nearest" })
    } finally {
      button.disabled = false
    }
  }

  /** A line with a button that opens a form under it. */
  const editable = (title, detail, label, makeForm) => {
    const place = el("div")
    const button = el("button.small", { type: "button", ariaExpanded: "false", ariaLabel: `${label} ${title.toLowerCase()}` }, label)
    const close = () => {
      place.replaceChildren()
      button.setAttribute("aria-expanded", "false")
      button.focus()
    }
    button.onclick = () => {
      if (place.firstChild) return close()
      place.replaceChildren(el("div.open", {}, makeForm(el("button", { type: "button", onclick: close }, "Cancel"))))
      button.setAttribute("aria-expanded", "true")
      place.querySelector("input, button")?.focus()
    }
    return el("div", {}, el("div.row", {}, el("span", {}, el("b", {}, title), detail && el("span.quiet", {}, detail)), button), place)
  }

  const provider = ({ id, name }) => {
    const linked = user.providers.includes(id)
    return el("div.row", {}, el("span", {}, el("b", {}, name), el("span.quiet", {}, linked ? "Linked" : "Not linked")),
      el("button.small", {
        type: "button",
        ariaLabel: `${linked ? "Unlink" : "Link"} ${name}`,
        onclick: act(() => fresh(async () => {
          if (!linked) return location.assign((await call("POST", `/providers/${id}`, { redirect_url: ACCOUNT })).url)
          await call("DELETE", `/providers/${id}`)
          await account(`${name} unlinked. Other devices are signed out.`)
        })),
      }, linked ? "Unlink" : "Link"))
  }

  const session = (one) => el("li.row", {},
    el("span", {}, el("b", {}, one.current ? "This browser" : browserName(one.user_agent)),
      el("span.quiet", {}, [one.current && browserName(one.user_agent), one.ip, whenUsed(one.last_used_at)].filter(Boolean).join(" · "))),
    el("button.small", {
      type: "button",
      ariaLabel: `Sign out ${one.current ? "this browser" : browserName(one.user_agent)}`,
      onclick: act(async () => {
        if (one.current) {
          await call("POST", "/sign-out", {})
          return go("/sign-in")
        }
        await call("DELETE", `/sessions/${one.id}`)
        await account("Signed out there.")
      }),
    }, "Sign out"))

  show(user.name ?? "Your account",
    !methods.mail && el("p.lead", {}, showEmail),
    error,
    line,
    el("section", { ariaLabel: "Ways to sign in" },
      methods.mail && editable("Email", showEmail, user.email ? "Change" : "Add", (cancel) => form("Send me a link", [emailField(user.email ? "New email" : "Email")], (typed) => fresh(async () => {
        const sent = await mustConfirm(call("POST", "/email", typed))
        await account(sent ? `First show that ${user.email} is yours: open the link we sent there. Then change it.` : `Open the link we sent to ${typed.email}.`)
      }), cancel)),
      // A password needs an email to go with it.
      user.email && editable("Password", user.has_password ? "Set" : "Not set", user.has_password ? "Change" : "Add", (cancel) => form("Save password", [passwordField("New password", "new-password")], (typed) => fresh(async () => {
        const sent = await mustConfirm(call("POST", "/password", typed))
        await account(sent ? `Open the link we sent to ${user.email}, and choose your password there.` : "Password saved. Other devices are signed out.")
      }), cancel)),
      ...methods.providers.map(provider)),
    el("section", {},
      el("h2", {}, "Where you're signed in"),
      el("ul", {}, ...sessions.map(session)),
      sessions.length === 1
        ? el("p.quiet", {}, "Nowhere else.")
        : el("div", {}, el("button.small", { type: "button", onclick: act(async () => { await call("DELETE", "/sessions"); go("/sign-in") }) }, "Sign out everywhere"))),
    organizations && el("section", {},
      el("h2", {}, "Organizations"),
      el("ul", {}, ...organizations.map((one) => el("li.row", {},
        el("span", {}, el("b", {}, one.name), el("span.quiet", {}, ROLES[one.role])),
        el("a.button.small", { href: `/organization?id=${one.id}`, ariaLabel: `Open ${one.name}` }, "Open")))),
      editable("New organization", "", "Make", (cancel) => form("Make it", [field("Name", { name: "name", maxLength: 100 })], async ({ name }) => {
        const { organization } = await call("POST", "/organizations", { name })
        go(`/organization?id=${organization.id}`)
      }, cancel))),
    el("section", {},
      editable("Account", "Deleting it can't be undone", "Delete", (cancel) => form("Delete it for good", [], () => fresh(async () => {
        await call("DELETE", "/user")
        show("Account deleted", el("p.lead", {}, "Everything about it is gone."), el("p.links", {}, el("a", { href: "/sign-up" }, "Sign up")))
        history.replaceState(null, "", "/sign-in")
      }), cancel))))
}

// ---- Organizations -------------------------------------------------------------------------

const ROLES = { owner: "Owner", admin: "Admin", member: "Member" }
/** From the most to the least. Someone may hand out their own role, and those after it. */
const mayGive = (mine) => Object.keys(ROLES).slice(Object.keys(ROLES).indexOf(mine))
const roleField = (roles, value = "member") =>
  el("label", {}, "Role", el("select", { name: "role" }, ...roles.map((role) => el("option", { value: role, selected: role === value }, ROLES[role]))))

/** Which one is always in the address, so two tabs can show two of them. */
async function organization(message = "") {
  const id = new URLSearchParams(location.search).get("id") ?? ""
  const place = `/organizations/${encodeURIComponent(id)}`
  const [{ organization: it }, { members }, { user }, methods] = await Promise.all([call("GET", place), call("GET", `${place}/members`), call("GET", ""), call("GET", "/methods")])
  const manages = it.role !== "member"
  const invitations = manages ? (await call("GET", `${place}/invitations`)).invitations : []
  const line = saidLine()
  say(line, message)

  /** Does it, after a fresh sign-in when it takes one. */
  const change = async (work) => {
    try {
      await work()
    } catch (error) {
      if (error.code !== "sign_in_again") throw error
      const here = location.pathname + location.search
      await askToSignIn({ title: "Sign in again", why: "It's been a while, and this is a big change.", returnTo: here, links: el("a", { href: here }, "Cancel"), email: user.email ?? "", then: () => organization("Signed in again. Now make your change.") })
    }
  }
  const act = (work) => async () => {
    try {
      await change(work)
    } catch (error) {
      say(line, explain(error), true)
      line.scrollIntoView({ block: "nearest" })
    }
  }

  const member = (one) => {
    const mine = one.id === user.id
    const name = one.name ?? one.email ?? "No name"
    const may = manages && mayGive(it.role).includes(one.role)
    return el("li.row", {},
      el("span", {}, el("b", {}, mine ? `${name} (you)` : name), el("span.quiet", {}, [one.name && one.email, !may && ROLES[one.role]].filter(Boolean).join(" · "))),
      may && el("select", {
        ariaLabel: `Role of ${name}`,
        async onchange(event) {
          await act(async () => {
            await call("POST", `${place}/members/${one.id}`, { role: event.target.value })
            await organization("Role changed.")
          })()
          event.target.value = one.role
        },
      }, ...mayGive(it.role).map((role) => el("option", { value: role, selected: role === one.role }, ROLES[role]))),
      (mine || may) && el("button.small", {
        type: "button", ariaLabel: mine ? "Leave" : `Take out ${name}`,
        onclick: act(async () => {
          await call("DELETE", `${place}/members/${one.id}`)
          await (mine ? go(ACCOUNT) : organization(`${name} is out.`))
        }),
      }, mine ? "Leave" : "Take out"))
  }

  show(it.name,
    line,
    el("section", {}, el("h2", {}, "Members"), el("ul", {}, ...members.map(member))),
    manages && methods.mail && el("section", {},
      el("h2", {}, "Invite someone"),
      el("ul", {}, ...invitations.map((one) => el("li.row", {},
        el("span", {}, el("b", {}, one.email), el("span.quiet", {}, `${ROLES[one.role]} · Waiting`)),
        el("button.small", { type: "button", ariaLabel: `Take back the invitation for ${one.email}`, onclick: act(async () => {
          await call("DELETE", `${place}/invitations/${one.id}`)
          await organization("Taken back.")
        }) }, "Take back")))),
      form("Send an invitation", [emailField(), roleField(mayGive(it.role))], (typed) => change(async () => {
        await call("POST", `${place}/invitations`, typed)
        await organization(`Invitation sent to ${typed.email}.`)
      }))),
    it.role === "owner" && el("section", {}, el("div.row", {},
      el("span", {}, el("b", {}, "Delete it"), el("span.quiet", {}, "For everyone in it. It can't be undone")),
      el("button.small", { type: "button", onclick: act(async () => { await call("DELETE", place); go(ACCOUNT) }) }, "Delete"))),
    el("p.links", {}, el("a", { href: ACCOUNT }, "Your account")))
}

/** The link in an invitation. It stays good while the person signs up or in. */
async function invitation() {
  const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? ""
  history.replaceState(null, "", location.pathname)
  if (!token) return show("Open the link again", el("p.lead", {}, "It's in the mail we sent you."))
  const ask = async () => {
    const { email, role, organization: { name } } = await call("POST", "/invitation", { token })
    const { user } = await call("GET", "")
    const lead = el("p.lead", {}, `As ${ROLES[role].toLowerCase()}, with ${email}.`)
    const signInFirst = () => askToSignIn({ title: "Sign in to join", why: `Use ${email}.`, email, links: el("a", { href: "/sign-up" }, "Sign up"), then: ask })
    if (user?.email !== email) return show(`Join ${name}?`, lead, el("button.main", { type: "button", onclick: signInFirst }, user ? "Sign in with that email" : "Sign in to join"))
    show(`Join ${name}?`, lead, form("Join", [], async () => {
      const { organization } = await call("POST", "/invitation/finish", { token })
      go(`/organization?id=${organization.id}`)
    }))
  }
  try {
    await ask()
  } catch (error) {
    if (error.code !== "invalid_token") throw error
    show("This invitation doesn't work any more", el("p.lead", {}, "It's old, was used, or was taken back. Ask for a new one."))
  }
}

async function signIn() {
  const { user } = await call("GET", "")
  if (user && !location.search) return go(HOME)
  await askToSignIn({ title: "Sign in", links: el("a", { href: "/sign-up" }, "Sign up"), then: () => go(HOME) })
}

// ---- Going from page to page ---------------------------------------------------------------

const PAGES = {
  [ACCOUNT]: () => account(),
  "/sign-in": signIn,
  "/sign-up": signUp,
  "/sign-up/finish": finishSignUp,
  "/reset-password": async () => askForEmail("Forgot your password?", "We send you a link to choose a new one.", "/reset-password", (email) => `If ${email} has an account, a mail is on its way.`),
  "/reset-password/finish": finishReset,
  "/change-email/finish": finishChangeEmail,
  "/organization": () => organization(),
  "/invitation": invitation,
}

async function open() {
  const page = PAGES[location.pathname]
  if (!page) return show("There's nothing here", el("p.links", {}, el("a", { href: ACCOUNT }, "Your account")))
  try {
    await page()
  } catch (error) {
    if (error.code === "signed_out") return go("/sign-in")
    show("Something went wrong", el("p.lead", {}, explain(error)), el("div", {}, el("button", { onclick: open }, "Try again")))
  }
}

function go(path) {
  if (!PAGES[new URL(path, location.href).pathname]) return location.assign(path) // the app's own
  history.pushState(null, "", path)
  scrollTo(0, 0)
  return open()
}

document.addEventListener("click", (event) => {
  const link = event.target.closest?.('a[href^="/"]:not([href^="/auth/"])')
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  go(link.getAttribute("href"))
})
addEventListener("popstate", open)
open()
