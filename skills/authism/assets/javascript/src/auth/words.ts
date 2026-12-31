// The rules for what people type: emails, passwords and names.
import { readFileSync } from "node:fs"
import { Refusal } from "./http"

const common = new Set(readFileSync(new URL("./common-passwords.txt", import.meta.url), "utf8").split(/\r?\n/))

/** The one way an address is written, or null. Printable ASCII only: Unicode look-alikes are not it. */
export function readEmail(typed: string): string | null {
  const email = typed.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase())
  if (email.length > 254 || !/^[!-~]+$/.test(email) || /["<>,;:\\()]/.test(email)) return null
  const [name, domain, more] = email.split("@")
  if (!name || !domain || more !== undefined) return null
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) return null
  return email
}

export function needEmail(typed: string): string {
  return readEmail(typed) ?? refuse("invalid_email", "That doesn't look like an email address.")
}

/** Kept exactly as typed: nothing is trimmed or cut. */
export function needGoodPassword(password: string, email: string) {
  const characters = [...password]
  if (characters.length < 8) refuse("weak_password", "Use at least 8 characters. A few unrelated words work well.")
  if (Buffer.byteLength(password) > 1024) refuse("weak_password", "That password is too long.")
  const lower = password.toLowerCase()
  if (common.has(lower) || lower === email || lower === email.split("@")[0] || new Set(characters).size < 5)
    refuse("weak_password", "That password is easy to guess. Try a few unrelated words.")
}

export function needName(typed: string | null): string | null {
  if (typed === null) return null
  const name = typed.trim()
  if (!name || [...name].length > 100 || /\p{Cc}/u.test(name)) refuse("invalid_request", "A name is 1 to 100 characters.")
  return name
}

/** A provider's name is made to fit instead of refused. */
export function cleanName(name: unknown): string | null {
  if (typeof name !== "string") return null
  return [...name.toWellFormed().replace(/\p{Cc}/gu, "").trim()].slice(0, 100).join("").trim() || null
}

/** Only what is safe to put in an <img>. */
export function cleanPicture(address: unknown): string | null {
  if (typeof address !== "string" || address.length > 2048 || !URL.canParse(address)) return null
  const url = new URL(address)
  return url.protocol === "https:" && !url.username ? url.href : null
}

function refuse(code: string, message: string): never {
  throw new Refusal(400, code, message)
}
