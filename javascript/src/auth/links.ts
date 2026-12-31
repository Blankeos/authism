// The one-time tokens inside mailed links.
import type { ExpressionBuilder } from "kysely"
import { type Tables, type Tx, db, now } from "./db"
import { Refusal } from "./http"
import { hasRoom } from "./limits"
import { hashSecret, newSecret } from "./secrets"

const HOURS = { sign_up: 24, reset_password: 1, change_email: 1 }
export type Purpose = keyof typeof HOURS

const invalidToken = () => new Refusal(400, "invalid_token", "This link is old or was already used. Ask for a new one.")

export async function makeLink(purpose: Purpose, email: string, userId: string | null, on: Tx | typeof db = db) {
  const token = newSecret()
  const time = now()
  await on
    .insertInto("auth_token")
    .values({ token_hash: hashSecret(token), purpose, email, user_id: userId, code_challenge: null, provider: null, provider_user_id: null, created_at: time, expires_at: time + HOURS[purpose] * 3600 })
    .execute()
  return token
}

/** Null when this inbox got enough of them. Both or neither is saved: a count without its link would shut the owner out. */
export const makeCountedLink = (purpose: "sign_up" | "reset_password", email: string, userId: string | null) =>
  db.transaction().execute(async (tx) => {
    // Deleted meanwhile? The mail still goes: whoever is in the account must not be able to stop it that way.
    const user = userId && (await tx.updateTable("auth_user").set({ updated_at: now() }).where("id", "=", userId).returning("id").executeTakeFirst())
    return (await hasRoom(purpose, email, tx)) ? makeLink(purpose, email, user ? user.id : null, tx) : null
  })

type User = ExpressionBuilder<Tables, "auth_user">

/**
 * The account that a reset link opens. The address must still be the account's: a link to an old inbox opens
 * nothing. While nobody has shown that inbox, any account that has it will do: whoever took the address may
 * have made a new one meanwhile.
 */
export const opensWith = (link: { email: string; user_id: string | null }) => (is: User) =>
  is.and([is("email", "=", link.email), is.or([is("id", "=", link.user_id), is("from_mail", "=", 0)])])

/** Looks without using it up, and says so at once when a reset link opens nothing any more. Only at links: what an app gets from the browser is none. */
export async function readLink(token: string, purpose?: Purpose) {
  const link = await db
    .selectFrom("auth_token").selectAll()
    .where("token_hash", "=", hashSecret(token)).where("purpose", "in", purpose ? [purpose] : Object.keys(HOURS)).where("expires_at", ">", now())
    .executeTakeFirst()
  if (!link?.email) throw invalidToken()
  const found = { ...link, email: link.email }
  if (link.purpose === "reset_password" && !(await db.selectFrom("auth_user").select("id").where(opensWith(found)).executeTakeFirst())) throw invalidToken()
  return found
}

/** One statement decides who used it: of many at once, one gets the row. */
export async function useLink(tx: Tx, token: string, purpose: Purpose) {
  const link = await tx
    .deleteFrom("auth_token")
    .where("token_hash", "=", hashSecret(token)).where("purpose", "=", purpose).where("expires_at", ">", now())
    .returningAll()
    .executeTakeFirst()
  if (!link) throw invalidToken()
  return link
}
export { invalidToken }
