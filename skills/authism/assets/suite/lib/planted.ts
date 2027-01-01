// Someone we put into the database ourselves: an app made from Authism that doesn't know them reads another one. Nothing is asked of the app but who that is.
import { type App, newEmail, newId, now } from "./harness"

/** `who` asks the app whose token this is. */
export async function knows(app: App, who: (token: string) => Promise<string | undefined>) {
  const [id, token] = [newId(), Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")]
  const [user, session] = [`u${id}`, `s${id}`]
  await app.db`INSERT INTO auth_user (id, email, created_at, updated_at) VALUES (${user}, ${newEmail("planted")}, ${now()}, ${now()})`
  await app.db`INSERT INTO auth_session (id, token_hash, user_id, created_at, last_used_at, expires_at) VALUES (${session}, ${new Bun.CryptoHasher("sha256").update(token).digest("hex")}, ${user}, ${now()}, ${now()}, ${now() + 600})`
  try {
    return (await who(token)) === user
  } finally {
    await app.db`DELETE FROM auth_user WHERE id = ${user}`
  }
}

/** Made before the recipe had versions: it says nothing about codes. */
export const isOld = (methods: object) => !("code" in methods)
