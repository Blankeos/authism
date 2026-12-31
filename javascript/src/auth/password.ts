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

export function isWeaker(stored: string) {
  const [, memory, time] = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),/.exec(stored) ?? []
  return !memory || Number(memory) < COST.memoryCost || Number(time) < COST.timeCost
}
