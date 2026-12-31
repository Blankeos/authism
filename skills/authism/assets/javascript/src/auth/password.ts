import { hash, verify } from "@node-rs/argon2"
import { newSecret } from "./secrets"

// Argon2id is this library's default. It hashes on the runtime's few worker threads, so a rush of
// sign-ins waits its turn instead of taking 19 MiB each at once.
const COST = { memoryCost: 19456, timeCost: 2, parallelism: 1 }

export const hashPassword = (password: string) => hash(password, COST)

const nobody = await hashPassword(newSecret())

/** Takes as long when there is nothing to compare with, so time doesn't tell who has an account. */
export async function checkPassword(stored: string | null | undefined, password: string) {
  const right = await verify(stored ?? nobody, password).catch(() => false)
  return Boolean(stored) && right
}

/** Made with other settings: weaker, or slow enough to stand out from an address nobody has. */
export const isOutdated = (stored: string) =>
  !stored.startsWith(`$argon2id$v=19$m=${COST.memoryCost},t=${COST.timeCost},p=${COST.parallelism}$`)
