// What the panel may show. Secrets are cut here, before anything is sent to the page.

/** Enough to recognise it by, far too little to use. */
const cut = (secret: string) => (secret ? `${secret.slice(0, 4)}…` : "")

const SECRET_PARAMS = ["token", "code", "state", "nonce", "code_challenge", "password", "new_password"]

/** Every long run of random-looking characters, wherever it is, and secrets by name in addresses. */
export function shortenText(text: string): string {
  return text
    .replace(new RegExp(`([?&#](?:${SECRET_PARAMS.join("|")})=)([^&#\\s"]*)`, "g"), (_, name, secret) => name + cut(secret))
    .replace(/[A-Za-z0-9_-]{24,}(\.[A-Za-z0-9_-]+)*/g, cut)
}

export function shortenJson(value: unknown, name = ""): unknown {
  if (Array.isArray(value)) return value.map((one) => shortenJson(one))
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, shortenJson(one, key)]))
  if (typeof value !== "string") return value
  if (/password/i.test(name)) return "••••••••"
  // A mailed code. Error codes have the same name, but are words.
  if (name === "code" && /\d/.test(value)) return cut(value)
  return /token|secret/i.test(name) ? cut(value) : shortenText(value)
}

/** A body as JSON when it is, shortened. */
export function shortenBody(text: string): unknown {
  if (!text) return null
  try {
    return shortenJson(JSON.parse(text))
  } catch {
    return `${text.length} characters that aren't JSON`
  }
}

export type SeenCookie = { name: string; value: string; attributes: string[]; cleared: boolean }

export function shortenCookie(line: string): SeenCookie {
  const [pair = "", ...attributes] = line.split(";").map((part) => part.trim())
  const [name = "", value = ""] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]
  return { name, value: cut(value), attributes, cleared: !value || attributes.some((one) => /^max-age=0$/i.test(one)) }
}
