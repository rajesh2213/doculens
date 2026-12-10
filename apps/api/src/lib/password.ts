import { argon2id, hash, verify, type HashOptions } from 'argon2';

export const argonOptions: HashOptions = {
  type: argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

/** Fixed material hashed once at startup for unknown-email login timing parity. */
const DUMMY_PASSWORD_MATERIAL = 'doculens-timing-dummy-v1';

let dummyPasswordHashPromise: Promise<string> | undefined;

/**
 * Create/cache the dummy Argon2id hash using the same parameters as real passwords.
 * Safe to call multiple times; only the first call performs hashing work.
 */
export function initDummyPasswordHash(): Promise<string> {
  dummyPasswordHashPromise ??= hash(DUMMY_PASSWORD_MATERIAL, argonOptions);
  return dummyPasswordHashPromise;
}

export async function getDummyPasswordHash(): Promise<string> {
  return initDummyPasswordHash();
}

export async function hashPassword(password: string): Promise<string> {
  return hash(password, argonOptions);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}
