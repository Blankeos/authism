// Attempts are counted before the work, in one statement, so asking many times at once doesn't help.
import { sql } from "kysely"
import { type Tx, db, now } from "./db"
import { CODE_LIVES } from "./codes"
import { Refusal, quietly } from "./http"
import { hashSecret } from "./secrets"

const MINUTE = 60
const HOUR = 60 * MINUTE

type Limit = { key: string; most: number; seconds: number }

/** Counts in this order and stops at the first that is full, so one blocked guesser can't fill the wider ones. */
export async function countSignIn(network: string, email: string | null) {
  // A blocked address must not write a row for every email it tries.
  await look({ key: `sign_in_address:${network}`, most: 100 })
  if (email) await count({ key: `sign_in:${email}:${network}`, most: 5, seconds: 15 * MINUTE })
  await count({ key: `sign_in_address:${network}`, most: 100, seconds: 15 * MINUTE })
  if (email) await count({ key: `sign_in_email:${email}`, most: 100, seconds: 24 * HOUR })
}

/**
 * One more code for this inbox. Counted before the work and said openly: every address gets a code, so this
 * tells nothing. The first is by who asks, so that one stranger can't use up the owner's codes.
 */
export async function countCode(network: string, email: string) {
  await count({ key: `mail:sign_in:${email}:${network}`, most: 5, seconds: HOUR })
  await count({ key: `mail:sign_in:${email}`, most: 10, seconds: HOUR })
}

/** Five tries for each code. False when they are used up: the code is as good as gone. */
export async function countTry(network: string, browser: string) {
  await look({ key: `sign_in_address:${network}`, most: 100 })
  const inTime = await fits({ key: `code:${hashSecret(browser)}`, most: 5, seconds: CODE_LIVES })
  await count({ key: `sign_in_address:${network}`, most: 100, seconds: 15 * MINUTE })
  return inTime
}

const forgive = (...keys: string[]) => quietly("a limit was not cleared", db.deleteFrom("auth_limit").where("key", "in", keys).execute())

/** A correct password clears this address only: otherwise the owner's sign-ins would hand a guesser a new hundred each time. */
export const forgiveSignIn = (network: string, email: string) => forgive(`sign_in:${email}:${network}`)

export const forgiveCode = (network: string, email: string) => forgive(`mail:sign_in:${email}:${network}`)

/** Its other links are gone too, so they no longer count. */
export const forgiveReset = (network: string, email: string) =>
  forgive(`sign_in:${email}:${network}`, `sign_in_email:${email}`, `mail:reset_password:${email}`)

export const countAsker = (network: string) => count({ key: `mail_address:${network}`, most: 20, seconds: HOUR })

/** Change-email mails count for who asks: anyone could keep others from adding their address otherwise. */
export const countChange = (userId: string, email: string) => count({ key: `mail:change_email:${userId}:${email}`, most: 5, seconds: HOUR })

/**
 * Whether one more mail of this kind may go to this inbox. Ask only when it would really go out: counted
 * earlier, a stranger could use up mails that nobody gets, and the owner would get no link.
 */
export const hasRoom = (kind: "sign_up" | "reset_password" | "account_exists", email: string, on: Tx | typeof db = db) =>
  fits({ key: `mail:${kind}:${email}`, most: 5, seconds: HOUR }, on)

/** Counts, and says whether it was still within the limit. */
async function fits(limit: Limit, on: Tx | typeof db = db) {
  try {
    await count(limit, on)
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

export const countOrganization = (userId: string) => count({ key: `organization:${userId}`, most: 20, seconds: 24 * HOUR })

/** By who invites, whatever organization it is for: otherwise an account is all it takes to fill a stranger's inbox. */
export async function countInvitation(userId: string, network: string, email: string) {
  await count({ key: `mail:invitation:${userId}:${email}`, most: 5, seconds: HOUR })
  await count({ key: `invite:${userId}`, most: 50, seconds: 24 * HOUR })
  await count({ key: `invite_address:${network}`, most: 100, seconds: 24 * HOUR })
}

export const countStart = (network: string) => count({ key: `start_address:${network}`, most: 60, seconds: 15 * MINUTE })

/** Refuses without writing, so that a blocked address can't keep the database busy. */
async function look({ key, most }: Omit<Limit, "seconds">, on: Tx | typeof db = db) {
  const full = await on
    .selectFrom("auth_limit").select("resets_at")
    .where("key", "=", key).where("count", ">=", most).where("resets_at", ">", now())
    .executeTakeFirst()
  if (full) throw tooMany(full.resets_at)
}

async function count({ key, most, seconds }: Limit, on: Tx | typeof db = db) {
  await look({ key, most }, on)
  const time = now()
  const over = sql<boolean>`auth_limit.resets_at <= ${time}`
  const row = await on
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
