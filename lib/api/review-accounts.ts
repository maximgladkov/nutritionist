import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// Password sign-in exists only for App Store review accounts. Everyone else signs in with an
// email code. REVIEW_ACCOUNTS lists them as comma-separated `email:hash` pairs, where the hash
// comes from `node --experimental-strip-types scripts/review-password-hash.ts`. The password
// itself is never stored.

const KEY_LENGTH = 32;
const SCRYPT_OPTIONS = { N: 16_384, maxmem: 64 * 1024 * 1024, p: 1, r: 8 };
const HASH_PREFIX = "scrypt";

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, SCRYPT_OPTIONS, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

// `scrypt.<salt>.<key>`, both base64url. Dots and base64url keep it safe in .env files,
// where `$` would be expanded.
export async function hashReviewPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return [HASH_PREFIX, salt.toString("base64url"), key.toString("base64url")].join(".");
}

async function matchesHash(password: string, stored: string): Promise<boolean> {
  const [prefix, salt, key, ...rest] = stored.split(".");
  if (prefix !== HASH_PREFIX || !salt || !key || rest.length > 0) {
    return false;
  }
  const expected = Buffer.from(key, "base64url");
  const actual = await derive(password, Buffer.from(salt, "base64url"));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function reviewAccounts(): Map<string, string> {
  const accounts = new Map<string, string>();
  for (const entry of (process.env.REVIEW_ACCOUNTS ?? "").split(",")) {
    const separator = entry.lastIndexOf(":");
    const email = entry.slice(0, separator).trim().toLowerCase();
    const hash = entry.slice(separator + 1).trim();
    if (separator > 0 && email && hash) {
      accounts.set(email, hash);
    }
  }
  return accounts;
}

// The email must already be trimmed and lowercased.
export function acceptsPassword(email: string): boolean {
  return reviewAccounts().has(email);
}

export async function checkReviewPassword(email: string, password: string): Promise<boolean> {
  const hash = reviewAccounts().get(email);
  return hash ? matchesHash(password, hash) : false;
}
