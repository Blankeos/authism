// The one-time code that brings someone from the phone's browser back into the app (RFC 8252, RFC 7636).
import { type Tables, type Tx, db, now } from "./db"
import { Refusal, badRequest } from "./http"
import { challengeOf, hashSecret, newSecret } from "./secrets"

const LIVES = 60

type For = { purpose: "app_sign_in"; user_id: string; provider: string } | { purpose: "app_link"; provider: string; provider_user_id: string }

/** It goes through the phone's browser and system, where others may see it. Alone it opens nothing. */
export async function makeAppCode(tx: Tx, code_challenge: string, what: For) {
  const code = newSecret()
  const time = now()
  await tx
    .insertInto("auth_token")
    .values({ user_id: null, provider_user_id: null, ...what, token_hash: hashSecret(code), email: null, code_challenge, created_at: time, expires_at: time + LIVES })
    .execute()
  return code
}

export const invalidAppCode = () => new Refusal(400, "invalid_code", "This sign-in is old or was already used. Start again.")

export function needVerifier(typed: string) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(typed)) throw badRequest()
  return typed
}

/** The row this code and verifier belong to. A wrong verifier finds none, and uses nothing up. */
export async function readAppCode(code: string, verifier: string, purpose: For["purpose"]): Promise<Tables["auth_token"]> {
  const row = await db
    .selectFrom("auth_token").selectAll()
    .where("token_hash", "=", hashSecret(code)).where("purpose", "=", purpose).where("code_challenge", "=", challengeOf(verifier)).where("expires_at", ">", now())
    .executeTakeFirst()
  if (!row) throw invalidAppCode()
  return row
}

/** One statement decides who used it: of many at once, one gets the row. */
export async function useAppCode(tx: Tx, { token_hash }: Tables["auth_token"]) {
  const row = await tx.deleteFrom("auth_token").where("token_hash", "=", token_hash).where("expires_at", ">", now()).returning("token_hash").executeTakeFirst()
  if (!row) throw invalidAppCode()
}
