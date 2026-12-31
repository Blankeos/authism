// Makes the tables in DATABASE_URL that are not there yet: bun src/setup.ts <the schema folder>
import { sql } from "kysely"
import { db } from "./auth/db"
import { settings } from "./auth/settings"

const kind = settings.databaseUrl.startsWith("file:") ? "sqlite" : "postgres"
const levels = [["auth_account", "1-sign-in"], ...(settings.organizations ? [["auth_organization", "2-organizations"]] : [])]
const there = new Set((await db.introspection.getTables()).map((table) => table.name))
for (const [table = "", level] of levels) {
  if (there.has(table)) {
    console.log(`${level}: already there.`)
    continue
  }
  const schema = await Bun.file(`${process.argv[2] ?? "schema"}/${kind}/${level}.sql`).text()
  const statements = schema.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)
  await db.transaction().execute(async (tx) => {
    for (const statement of statements) await sql.raw(statement).execute(tx)
  })
  console.log(`${level}: ready.`)
}
await db.destroy()
