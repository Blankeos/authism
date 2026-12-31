// The one-time tokens inside mailed links.
import { type Tx, db, now } from "./db"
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
    .values({ token_hash: hashSecret(token), purpose, email, user_id: userId, created_at: time, expires_at: time + HOURS[purpose] * 3600 })
    .execute()
  return token
}

/** Null when this inbox got enough of them. Both or neither is saved: a count without its link would shut the owner out. */
export const makeCountedLink = (purpose: "sign_up" | "reset_password", email: string, userId: string | null) =>
  db.transaction().execute(async (tx) => ((await hasRoom(purpose, email, tx)) ? makeLink(purpose, email, userId, tx) : null))

/** Looks without using it up. */
export async function readLink(token: string, purpose?: Purpose) {
  let query = db.selectFrom("auth_token").selectAll().where("token_hash", "=", hashSecret(token)).where("expires_at", ">", now())
  if (purpose) query = query.where("purpose", "=", purpose)
  const link = await query.executeTakeFirst()
  if (!link) throw invalidToken()
  return link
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
