import { createHash, randomBytes } from "node:crypto"

/** 256 random bits, for anything that opens something: 43 characters. */
export const newSecret = () => randomBytes(32).toString("base64url")

/** What the database keeps instead of the secret. */
export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex")

/** 128 random bits, for names that open nothing. */
export const newId = () => randomBytes(16).toString("hex")

/** PKCE, method S256. */
export const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url")
