// The page of the pretend providers: pick who you are, no questions asked.
import { PROVIDERS, type Person, type Providers } from "../../suite/lib/providers"

const PEOPLE = [
  { name: "Alex Rivers", email: "alex@example.com" },
  { name: "Sam Stone", email: "sam@example.com" },
]

const escape = (text: string) => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`)

/** The same email is always the same person there. */
const idOf = (email: string) => String(new Bun.CryptoHasher("sha256").update(email).digest().readUIntBE(0, 6))

export function providerPage(providers: Providers) {
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    const id = providers.whose(req.url)
    if (!id) return new Response("?", { status: 404 })
    const { name, email: tells, verified } = PROVIDERS[id]!
    if (req.method === "POST") {
      const form = await req.formData()
      if (form.has("cancel")) {
        const back = new URL(url.searchParams.get("redirect_uri") ?? "")
        back.searchParams.set("error", "access_denied")
        back.searchParams.set("state", url.searchParams.get("state") ?? "")
        return Response.redirect(back.toString(), 303)
      }
      const email = String(form.get("person") || form.get("email")).trim().toLowerCase()
      const known = PEOPLE.find((one) => one.email === email)
      const person: Person = { id: idOf(email), email, name: known?.name ?? email.split("@")[0], verified: Boolean(known) || form.has("verified") }
      return Response.redirect(providers.approve(req.url, person), 303)
    }
    return new Response(page(name, { email: Boolean(tells), verified: Array.isArray(verified) }), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" },
    })
  }
}

const page = (name: string, tells: { email: boolean; verified: boolean }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pretend ${name}</title>
<style>
:root { color-scheme: light dark; --page: #f4f6f5; --ink: #1d2624; --quiet: #566360; --line: #a9b5b1; --card: #fff; --hover: #e3e9e6; --ring: #1f5fbf }
@media (prefers-color-scheme: dark) { :root { --page: #161b1a; --ink: #eef3f1; --quiet: #a7b5b1; --line: #61706b; --card: #242c2a; --hover: #323c39; --ring: #8ab8ff } }
* { box-sizing: border-box }
body { margin: 0; background: var(--page); color: var(--ink); font: 16px/1.5 system-ui, sans-serif }
main { max-width: 408px; margin: 0 auto; padding: 72px 24px; display: grid; gap: 24px }
h1 { font-size: 26px; line-height: 1.2; margin: 0 }
p { margin: 0; color: var(--quiet) }
form { display: grid; gap: 12px }
button { font: inherit; font-weight: 600; min-height: 48px; padding: 0 20px; border: 0; border-radius: 12px; background: var(--card); color: inherit; cursor: pointer }
button:hover { background: var(--hover) }
button.person { display: grid; padding: 12px 20px; text-align: left }
button span { font-weight: 400; color: var(--quiet); font-size: 14px }
label { display: grid; gap: 6px; font-weight: 600; font-size: 15px }
label.check { display: flex; align-items: center; gap: 10px; font-weight: 400; min-height: 32px }
input[type=email] { font: inherit; font-weight: 400; height: 48px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--line); background: transparent; color: inherit; width: 100% }
input[type=checkbox] { width: 20px; height: 20px; margin: 0; accent-color: #46524f }
:focus-visible { outline: 3px solid var(--ring); outline-offset: 2px }
</style>
</head>
<body>
<main>
<h1>Pretend ${name}</h1>
<p>Part of the demo. It isn't ${name}, and nothing leaves this computer.${tells.email ? "" : ` ${name} never tells the email.`}</p>
<form method="post">
${PEOPLE.map((one) => `<button class="person" name="person" value="${escape(one.email)}">${escape(one.name)}<span>${escape(one.email)}</span></button>`).join("\n")}
</form>
<form method="post">
<label>Someone else<input type="email" name="email" required autocomplete="off" placeholder="name@example.com"></label>
${tells.verified ? `<label class="check"><input type="checkbox" name="verified" checked> ${name} verified this email</label>
` : ""}<button>Continue</button>
</form>
<form method="post"><button name="cancel" value="1">Cancel</button></form>
</main>
</body>
</html>`
