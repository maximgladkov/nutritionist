import { createPublicKey, verify } from "node:crypto";

const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const GOOGLE_KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const KEYS_TTL_MS = 60 * 60_000;

export type GoogleIdentity = {
  email: string | null;
  emailVerified: boolean;
  // The Google Workspace domain of the account, when it's one.
  hostedDomain: string | null;
  name: string | null;
  sub: string;
};

type GoogleJwk = { alg?: string; e?: string; kid?: string; kty?: string; n?: string; use?: string };

let cachedKeys: { at: number; keys: GoogleJwk[] } | null = null;

async function googleKeys(forceRefresh = false): Promise<GoogleJwk[]> {
  if (!forceRefresh && cachedKeys && Date.now() - cachedKeys.at < KEYS_TTL_MS) {
    return cachedKeys.keys;
  }
  const response = await fetch(GOOGLE_KEYS_URL);
  if (!response.ok) {
    throw new Error(`Google keys request failed: ${response.status}`);
  }
  const body = (await response.json()) as { keys?: GoogleJwk[] };
  cachedKeys = { at: Date.now(), keys: body.keys ?? [] };
  return cachedKeys.keys;
}

// The OAuth client ids a token may be issued for: the web ("server") client the Android app asks
// for, and the iOS client.
export function allowedGoogleAudiences(): string[] {
  return (process.env.GOOGLE_CLIENT_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function decodeSegment<T>(segment: string): T {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as T;
}

// Verifies an ID token from Sign in with Google: RS256 signature against Google's published keys,
// issuer, audience (our client ids) and expiry.
export async function verifyGoogleIdToken(token: string): Promise<GoogleIdentity> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed ID token");
  }
  const [rawHeader, rawPayload, rawSignature] = parts as [string, string, string];
  const header = decodeSegment<{ alg?: string; kid?: string }>(rawHeader);
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported ID token");
  }
  let jwk = (await googleKeys()).find((key) => key.kid === header.kid);
  if (!jwk) {
    jwk = (await googleKeys(true)).find((key) => key.kid === header.kid);
  }
  if (!jwk) {
    throw new Error("Unknown Google signing key");
  }
  const signed = verify(
    "RSA-SHA256",
    Buffer.from(`${rawHeader}.${rawPayload}`),
    createPublicKey({ format: "jwk", key: jwk }),
    Buffer.from(rawSignature, "base64url"),
  );
  if (!signed) {
    throw new Error("Bad ID token signature");
  }
  const claims = decodeSegment<{
    aud?: string;
    email?: string;
    email_verified?: boolean | string;
    exp?: number;
    hd?: string;
    iss?: string;
    name?: string;
    sub?: string;
  }>(rawPayload);
  if (!claims.iss || !GOOGLE_ISSUERS.has(claims.iss)) {
    throw new Error("Wrong issuer");
  }
  if (!claims.aud || !allowedGoogleAudiences().includes(claims.aud)) {
    throw new Error("ID token is for another app");
  }
  if (!claims.exp || claims.exp * 1000 <= Date.now()) {
    throw new Error("ID token expired");
  }
  if (!claims.sub) {
    throw new Error("ID token has no subject");
  }
  return {
    email: claims.email?.toLowerCase() ?? null,
    emailVerified: claims.email_verified === true || claims.email_verified === "true",
    hostedDomain: claims.hd?.toLowerCase() || null,
    name: claims.name?.trim() || null,
    sub: claims.sub,
  };
}

// Whether Google speaks for this address, so it may open an account made another way: a verified
// Gmail address, or one in the Workspace domain the account belongs to. Any other address was only
// checked once, when the Google account was made, and may belong to someone else by now.
export function googleOwnsEmail(identity: GoogleIdentity): boolean {
  if (!identity.email || !identity.emailVerified) return false;
  const domain = identity.email.split("@")[1] ?? "";
  return domain === "gmail.com" || (identity.hostedDomain !== null && domain === identity.hostedDomain);
}
