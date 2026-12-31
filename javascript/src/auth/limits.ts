// Attempts are counted before the work, in one statement, so asking many times at once doesn't help.
import { sql } from "kysely"
import { db, now } from "./db"
import { Refusal, quietly } from "./http"
import type { Purpose } from "./links"

const MINUTE = 60
const HOUR = 60 * MINUTE

type Limit = { key: string; most: number; seconds: number }

/** Counts in this order and stops at the first that is full, so one blocked guesser can't fill the wider ones. */
export async function countSignIn(network: string, email: string | null) {
  // Only a look: a blocked address must not write a row for every email it tries.
  const address = await db
    .selectFrom("auth_limit").selectAll()
    .where("key", "=", `sign_in_address:${network}`).where("count", ">=", 100).where("resets_at", ">", now())
    .executeTakeFirst()
  if (address) throw tooMany(address.resets_at)

  if (email) await count({ key: `sign_in:${email}:${network}`, most: 5, seconds: 15 * MINUTE })
  await count({ key: `sign_in_address:${network}`, most: 100, seconds: 15 * MINUTE })
  if (email) await count({ key: `sign_in_email:${email}`, most: 100, seconds: 24 * HOUR })
}

const forgive = (...keys: string[]) => quietly("a limit was not cleared", db.deleteFrom("auth_limit").where("key", "in", keys).execute())

/** A correct password clears this address only: otherwise the owner's sign-ins would hand a guesser a new hundred each time. */
export const forgiveSignIn = (network: string, email: string) => forgive(`sign_in:${email}:${network}`)

export const forgiveReset = (network: string, email: string) => forgive(`sign_in:${email}:${network}`, `sign_in_email:${email}`)

export const countAsker = (network: string) => count({ key: `mail_address:${network}`, most: 20, seconds: HOUR })

/** `who` it is about: an address, or for a new address the user who asks and the address. */
export const countMail = (purpose: Purpose, who: string) => count({ key: `mail:${purpose}:${who}`, most: 5, seconds: HOUR })

/**
 * Whether one more reset may go to this address. Asked only when a mail would really go out: counted earlier,
 * a stranger could use them up while there is no account, and the owner would get none.
 */
export async function mayReset(email: string) {
  try {
    await countMail("reset_password", email)
    return true
  } catch (error) {
    if (error instanceof Refusal) return false
    throw error
  }
}

/** Making accounts without a mail in between. */
export const countSignUp = (network: string) => count({ key: `sign_up_address:${network}`, most: 20, seconds: HOUR })

/** Hashing is slow on purpose. `who` is a user's id, or the hash of the link: nobody else can fill it up. */
export const countPassword = (who: string) => count({ key: `set_password:${who}`, most: 10, seconds: HOUR })

export const countStart = (network: string) => count({ key: `start_address:${network}`, most: 60, seconds: 15 * MINUTE })

async function count({ key, most, seconds }: Limit) {
  const time = now()
  const over = sql<boolean>`auth_limit.resets_at <= ${time}`
  const row = await db
    .insertInto("auth_limit")
    .values({ key, count: 1, resets_at: time + seconds })
    .onConflict((clash) =>
      clash.column("key").doUpdateSet({
        count: sql`CASE WHEN ${over} THEN 1 ELSE auth_limit.count + 1 END`,
        resets_at: sql`CASE WHEN ${over} THEN excluded.resets_at ELSE auth_limit.resets_at END`,
      }),
    )
    .returning(["count", "resets_at"])
    .executeTakeFirstOrThrow()
  if (row.count > most) throw tooMany(row.resets_at)
}

const tooMany = (resetsAt: number) =>
  new Refusal(429, "too_many_requests", "Too many tries. Wait a little, then try again.", {
    "Retry-After": String(Math.max(1, resetsAt - now())),
  })
