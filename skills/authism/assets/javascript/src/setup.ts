// Makes the tables in DATABASE_URL, once: bun run setup
import { sql } from "kysely"
import { db } from "./auth/db"
import { settings } from "./auth/settings"

const kind = settings.databaseUrl.startsWith("file:") ? "sqlite" : "postgres"
const schema = await Bun.file(new URL(`../../schema/${kind}.sql`, import.meta.url)).text()
const statements = schema.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)
await db.transaction().execute(async (tx) => {
  for (const statement of statements) await sql.raw(statement).execute(tx)
})
await db.destroy()
console.log("The tables are ready.")
