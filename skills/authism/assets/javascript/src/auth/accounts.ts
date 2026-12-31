// What signs a user in: their rows of auth_account. One may be a password, the others are at providers.
import { type Tx, db, now } from "./db"
import { nameOf, opens } from "./providers"

/** Its place in `provider`. No provider may ever have this name. */
export const PASSWORD = "password"

/** One question, whether or not there is an account: a second one would take time that tells. */
export const findPassword = (email: string) =>
  db.selectFrom("auth_account")
    .innerJoin("auth_user", "auth_user.id", "auth_account.user_id")
    .select(["auth_account.user_id", "auth_account.password_hash"])
    .where("auth_user.email", "=", email).where("auth_account.provider", "=", PASSWORD)
    .executeTakeFirst()

/** Sets the first one, or takes the place of the one there is. Keyed by the user's id, so another email changes nothing. */
export const setPassword = (tx: Tx, userId: string, password_hash: string) =>
  tx.insertInto("auth_account")
    .values({ provider: PASSWORD, provider_user_id: userId, user_id: userId, password_hash, created_at: now() })
    .onConflict((clash) => clash.columns(["provider", "provider_user_id"]).doUpdateSet({ password_hash }))
    .execute()

/** The names of what opens an account: `password` first, then its providers. */
export async function waysOf(userId: string) {
  return inOrder(await db.selectFrom("auth_account").select("provider").where("user_id", "=", userId).execute())
}

/**
 * As a mail calls them: what still opens the account now. A provider that is off, or at another server than
 * the one that is set, does not, and nobody could unlink it by the advice in that mail.
 */
export async function namesOfWays(tx: Tx, userId: string, except: string) {
  const all = await tx.selectFrom("auth_account").select(["provider", "provider_user_id"]).where("user_id", "=", userId).where("provider", "!=", except).execute()
  return inOrder(all.filter((one) => one.provider === PASSWORD || opens(one.provider, one.provider_user_id))).map((name) => (name === PASSWORD ? "A password" : nameOf(name)))
}

export const inOrder = (rows: { provider: string }[]) =>
  rows.map((row) => row.provider).sort((a, b) => Number(b === PASSWORD) - Number(a === PASSWORD) || (a < b ? -1 : 1))
