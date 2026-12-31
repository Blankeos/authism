// The short codes that sign someone in. Eight digits can be guessed, so three things guard them: only the
// browser that asked can use one, it has a few tries, and what the database keeps is made with a key.
import { createHmac, randomInt } from "node:crypto"
import { type Tx, db, now } from "./db"
import { Refusal } from "./http"
import { newSecret } from "./secrets"
import { settings } from "./settings"

export const CODE_LIVES = 600

/** Without the key, whoever can read the table would find the digits by trying them all. */
const hashCode = (browser: string, code: string) => createHmac("sha256", settings.codeKey!).update(`${browser}.${code}`).digest("hex")

export const invalidCode = () => new Refusal(400, "invalid_code", "That code is wrong, old or already used. Check it, or ask for a new one.")

/** `browser` goes into a cookie, `code` into the mail. */
export async function makeCode(email: string) {
  const browser = newSecret()
  const code = String(randomInt(1e8)).padStart(8, "0")
  const time = now()
  await db
    .insertInto("auth_token")
    .values({ token_hash: hashCode(browser, code), purpose: "sign_in", email, user_id: null, code_challenge: null, provider: null, provider_user_id: null, created_at: time, expires_at: time + CODE_LIVES })
    .execute()
  return { browser, code }
}

/** The address it was sent to. Looks without using it up. People type it with the space it is shown with. */
export async function readCode(browser: string | null, typed: string) {
  if (!browser) throw invalidCode()
  const token_hash = hashCode(browser, typed.replace(/[\s-]/g, ""))
  const row = await db
    .selectFrom("auth_token").select(["token_hash", "email"])
    .where("token_hash", "=", token_hash).where("purpose", "=", "sign_in").where("expires_at", ">", now())
    .executeTakeFirst()
  if (!row?.email) throw invalidCode()
  return { ...row, email: row.email }
}

export async function useCode(tx: Tx, token_hash: string) {
  const row = await tx
    .deleteFrom("auth_token")
    .where("token_hash", "=", token_hash).where("purpose", "=", "sign_in").where("expires_at", ">", now())
    .returning("email")
    .executeTakeFirst()
  if (!row) throw invalidCode()
}
