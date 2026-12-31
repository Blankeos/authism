// Attempts are counted before the work, in one statement, so asking many times at once doesn't help.
import { sql } from "kysely"
import { db, now } from "./db"
import { Refusal } from "./http"

const MINUTE = 60
const HOUR = 60 * MINUTE

type Limit = { key: string; most: number; seconds: number }

/** Counts in this order and stops at the first that is full, so one blocked guesser can't fill the wider ones. */
export async function countSignIn(network: string, email: string | null) {
  if (email) await count({ key: `sign_in:${email}:${network}`, most: 5, seconds: 15 * MINUTE })
  await count({ key: `sign_in_address:${network}`, most: 100, seconds: 15 * MINUTE })
  if (email) await count({ key: `sign_in_email:${email}`, most: 100, seconds: 24 * HOUR })
}

export async function forgiveSignIn(network: string, email: string) {
  await db.deleteFrom("auth_limit").where("key", "in", [`sign_in:${email}:${network}`, `sign_in_email:${email}`]).execute()
}

export async function countMail(network: string, email: string) {
  await count({ key: `mail_address:${network}`, most: 20, seconds: HOUR })
  await count({ key: `mail:${email}`, most: 5, seconds: HOUR })
}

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
  if (row.count > most)
    throw new Refusal(429, "too_many_requests", "Too many tries. Wait a little, then try again.", {
      "Retry-After": String(Math.max(1, row.resets_at - time)),
    })
}
