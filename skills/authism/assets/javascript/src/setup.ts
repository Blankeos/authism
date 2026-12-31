// Makes the tables in DATABASE_URL, once: bun src/setup.ts <folder with the .sql files>
import { sql } from "kysely"
import { db } from "./auth/db"
import { settings } from "./auth/settings"

const kind = settings.databaseUrl.startsWith("file:") ? "sqlite" : "postgres"
if ((await db.introspection.getTables()).some((table) => table.name === "auth_user")) {
  console.log("The tables are already there.")
  process.exit()
}
const schema = await Bun.file(`${process.argv[2] ?? "schema"}/${kind}.sql`).text()
const statements = schema.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)
await db.transaction().execute(async (tx) => {
  for (const statement of statements) await sql.raw(statement).execute(tx)
})
await db.destroy()
console.log("The tables are ready.")
