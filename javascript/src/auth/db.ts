// The tables of ../../../schema, typed, on PostgreSQL or SQLite.
import { Kysely, SqliteDialect, type Transaction } from "kysely"
import { PostgresJSDialect } from "kysely-postgres-js"
import postgres from "postgres"
import { settings } from "./settings"

export type Tables = {
  auth_user: {
    id: string; email: string | null; email_confirmed_at: number | null; from_mail: 0 | 1; auto_link: 0 | 1
    name: string | null; picture: string | null; created_at: number; updated_at: number
  }
  auth_account: { provider: string; provider_user_id: string; user_id: string; password_hash: string | null; created_at: number }
  auth_session: {
    id: string; token_hash: string; user_id: string; created_at: number; last_used_at: number; expires_at: number
    ip: string | null; user_agent: string | null; provider: string | null
  }
  auth_token: {
    token_hash: string; purpose: string; email: string | null; user_id: string | null
    code_challenge: string | null; provider: string | null; provider_user_id: string | null; created_at: number; expires_at: number
  }
  auth_flow: {
    state_hash: string; browser_hash: string; provider: string; purpose: "sign_in" | "link"; verifier: string; nonce: string
    redirect_url: string; code_challenge: string | null; user_id: string | null; expires_at: number
  }
  auth_limit: { key: string; count: number; resets_at: number }
  // Level 2, only there with AUTH_ORGANIZATIONS=on.
  auth_organization: { id: string; name: string; created_at: number; updated_at: number }
  auth_member: { organization_id: string; user_id: string; role: Role; created_at: number }
  auth_invitation: {
    id: string; token_hash: string; organization_id: string; email: string; role: Role; invited_by: string
    created_at: number; expires_at: number
  }
}
export type Role = "owner" | "admin" | "member"

export type UserRow = Tables["auth_user"]
export type SessionRow = Tables["auth_session"]
export type Tx = Transaction<Tables>

export const db = new Kysely<Tables>({ dialect: await dialect(settings.databaseUrl) })

/** Whole unix seconds, as every table keeps them. */
export const now = () => Math.floor(Date.now() / 1000)

/** Did a write lose because the email was taken a moment before? */
export const isTaken = (error: unknown) =>
  error instanceof Error && "code" in error && ["23505", "SQLITE_CONSTRAINT_UNIQUE"].includes(String(error.code))

async function dialect(url: string) {
  if (/^postgres(ql)?:/.test(url)) {
    // BIGINT arrives as text otherwise; unix seconds fit a number.
    const bigint = { to: 20, from: [20], parse: Number, serialize: String }
    return new PostgresJSDialect({ postgres: postgres(url, { types: { bigint }, onnotice: () => {} }) })
  }
  const { Database } = await import("bun:sqlite")
  const file = new Database(url.slice("file:".length), { create: true, strict: true })
  file.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL")
  return new SqliteDialect({
    database: {
      close: () => file.close(),
      prepare(sql) {
        // A transaction that reads first and then writes is refused at once when someone else wrote in between.
        const statement = file.query<unknown, any[]>(sql === "begin" ? "begin immediate" : sql)
        return {
          reader: statement.columnNames.length > 0,
          all: (values) => statement.all(...values),
          run: (values) => statement.run(...values),
          iterate: (values) => statement.iterate(...values),
        }
      },
    },
  })
}
