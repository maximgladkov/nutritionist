import { randomInt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { ensureEmailIdentity } from "../../identity.ts";
import { prisma } from "../../prisma.ts";
import { fillProfileDetails } from "../../profile.ts";
import { apiDeps } from "../deps.ts";
import { googleOwnsEmail } from "../google.ts";
import { acceptsPassword, checkReviewPassword } from "../review-accounts.ts";
import { ApiError, unauthorized } from "../errors.ts";
import { json, noContent, readJson } from "../http.ts";
import type { RouteDefinition } from "../router.ts";
import { hashToken, issueTokens, revokeRefreshToken, rotateRefreshToken } from "../tokens.ts";
import { toMeView } from "./me.ts";

const CODE_TTL_MS = 10 * 60_000;
const MAX_ATTEMPTS = 5;
const MAX_CODES_PER_WINDOW = 5;
const CODE_WINDOW_MS = 15 * 60_000;
const MAX_PASSWORD_FAILURES_PER_WINDOW = 10;
// Failed password attempts are kept as spent email-code rows with this hash, so the limit needs
// no table of its own. A consumed row can never be used to sign in.
const PASSWORD_FAILURE_HASH = "password-failure";

// A new account made from an app that has the onboarding flow starts with it pending, so that app
// walks the person through it once. Older apps don't ask, and their new accounts never get it, so
// a later app update doesn't send someone who's already settled in through it.
const NEW_ACCOUNT_ONBOARDING = { profile: { create: { preferences: { onboarding: "pending" } } } };

const emailSchema = z.string().trim().toLowerCase().pipe(z.email({ message: "Enter a valid email address." }));

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function startEmailSignIn({ request }: { request: Request }) {
  const body = await readJson(request, z.object({ email: emailSchema, locale: z.string().optional() }));
  const now = apiDeps().now();
  // A review account signs in with its password: the app asks for it instead of a code.
  if (acceptsPassword(body.email)) {
    return json({ method: "password" });
  }
  const recent = await prisma.emailLoginCode.count({
    where: { createdAt: { gte: new Date(now.getTime() - CODE_WINDOW_MS) }, email: body.email },
  });
  if (recent >= MAX_CODES_PER_WINDOW) {
    throw new ApiError(429, "too_many_requests", "Too many codes requested. Try again in a few minutes.");
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await prisma.emailLoginCode.create({
    data: { codeHash: hashToken(`${body.email}:${code}`), email: body.email, expiresAt: new Date(now.getTime() + CODE_TTL_MS) },
  });
  await apiDeps().sendEmailCode({ code, email: body.email, locale: body.locale ?? "en" });
  return noContent();
}

async function verifyEmailSignIn({ request }: { request: Request }) {
  const body = await readJson(
    request,
    z.object({
      code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code."),
      deviceName: z.string().max(120).optional(),
      email: emailSchema,
      onboarding: z.boolean().optional(),
    }),
  );
  const now = apiDeps().now();
  const row = await prisma.emailLoginCode.findFirst({
    orderBy: { createdAt: "desc" },
    where: { consumedAt: null, email: body.email, expiresAt: { gt: now } },
  });
  if (!row || row.attempts >= MAX_ATTEMPTS) {
    throw unauthorized("That code expired. Request a new one.");
  }
  if (!sameHash(row.codeHash, hashToken(`${body.email}:${body.code}`))) {
    await prisma.emailLoginCode.update({ data: { attempts: { increment: 1 } }, where: { id: row.id } });
    throw unauthorized("That code is not correct.");
  }
  const consumed = await prisma.emailLoginCode.updateMany({
    data: { consumedAt: now },
    where: { consumedAt: null, id: row.id },
  });
  if (consumed.count === 0) {
    throw unauthorized("That code expired. Request a new one.");
  }
  return signInEmail(body.email, body.deviceName, body.onboarding === true);
}

// `onboarding`: the app has the onboarding flow, so a new account starts with it pending.
async function signInEmail(email: string, deviceName: string | undefined, onboarding = false) {
  const now = apiDeps().now();
  const user = await prisma.user.upsert({
    create: { email, emailVerified: now, ...(onboarding ? NEW_ACCOUNT_ONBOARDING : {}) },
    update: {},
    where: { email },
  });
  if (!user.emailVerified) {
    await prisma.user.update({ data: { emailVerified: now }, where: { id: user.id } });
  }
  await ensureEmailIdentity(user.id, email);
  const tokens = await issueTokens(user.id, deviceName);
  return json({ ...tokens, user: await toMeView(user.id) });
}

// Only emails in REVIEW_ACCOUNTS have a password (see review-accounts.ts).
async function passwordSignIn({ request }: { request: Request }) {
  const body = await readJson(
    request,
    z.object({ deviceName: z.string().max(120).optional(), email: emailSchema, password: z.string().min(1).max(200) }),
  );
  if (!acceptsPassword(body.email)) {
    throw unauthorized("That email or password is not correct.");
  }
  const now = apiDeps().now();
  const failures = await prisma.emailLoginCode.count({
    where: {
      codeHash: PASSWORD_FAILURE_HASH,
      createdAt: { gte: new Date(now.getTime() - CODE_WINDOW_MS) },
      email: body.email,
    },
  });
  if (failures >= MAX_PASSWORD_FAILURES_PER_WINDOW) {
    throw new ApiError(429, "too_many_requests", "Too many attempts. Try again in a few minutes.");
  }
  if (!(await checkReviewPassword(body.email, body.password))) {
    await prisma.emailLoginCode.create({
      data: { codeHash: PASSWORD_FAILURE_HASH, consumedAt: now, email: body.email, expiresAt: now },
    });
    throw unauthorized("That email or password is not correct.");
  }
  return signInEmail(body.email, body.deviceName);
}

async function verifiedAppleIdentity(identityToken: string) {
  try {
    return await apiDeps().verifyAppleToken(identityToken);
  } catch (error) {
    console.warn("api: Apple identity token rejected", error);
    throw unauthorized("Apple sign-in failed. Try again.");
  }
}

// Finds the account for a sign-in provider's user: first by that identity, then by an email the
// provider verified that already has an account, else a new account.
async function resolveProviderUser(
  provider: "apple" | "google",
  providerUserId: string,
  // A verified email, or null. `linkable` is false for an address that must never join an account
  // made another way.
  email: { address: string; linkable: boolean } | null,
  onboarding: boolean,
) {
  const identity = await prisma.channelIdentity.findUnique({
    include: { user: true },
    where: { provider_providerUserId: { provider, providerUserId } },
  });
  if (identity) {
    return identity.user;
  }
  const owner = email ? await prisma.user.findUnique({ where: { email: email.address } }) : null;
  const existing = owner && email?.linkable ? owner : null;
  const user =
    existing ??
    (await prisma.user.create({
      data: {
        email: email && !owner ? email.address : null,
        emailVerified: email && !owner ? apiDeps().now() : null,
        ...(onboarding ? NEW_ACCOUNT_ONBOARDING : {}),
      },
    }));
  await prisma.channelIdentity.create({ data: { provider, providerUserId, userId: user.id } });
  if (user.email) {
    await ensureEmailIdentity(user.id, user.email);
  }
  return user;
}

async function resolveAppleUser(apple: Awaited<ReturnType<typeof verifiedAppleIdentity>>, onboarding = false) {
  const email = apple.email && apple.emailVerified ? apple.email : null;
  // A relay address (…@privaterelay.appleid.com) never matches an account made another way.
  return resolveProviderUser("apple", apple.sub, email ? { address: email, linkable: !apple.isPrivateEmail } : null, onboarding);
}

async function verifiedGoogleIdentity(idToken: string) {
  try {
    return await apiDeps().verifyGoogleToken(idToken);
  } catch (error) {
    console.warn("api: Google ID token rejected", error);
    throw unauthorized("Google sign-in failed. Try again.");
  }
}

const appleBodySchema = z.object({
  deviceName: z.string().max(120).optional(),
  fullName: z.string().trim().max(80).optional(),
  identityToken: z.string().min(20),
  onboarding: z.boolean().optional(),
});

const googleBodySchema = z.object({
  deviceName: z.string().max(120).optional(),
  idToken: z.string().min(20),
  onboarding: z.boolean().optional(),
});

export { verifiedAppleIdentity, verifiedGoogleIdentity };

export const authRoutes: RouteDefinition[] = [
  {
    auth: false,
    async handler({ request }) {
      const body = await readJson(request, appleBodySchema);
      const apple = await verifiedAppleIdentity(body.identityToken);
      const user = await resolveAppleUser(apple, body.onboarding === true);
      // Apple shares the name only the first time, so it's kept if there's none yet.
      if (body.fullName) {
        await fillProfileDetails(user.id, { name: body.fullName });
      }
      const tokens = await issueTokens(user.id, body.deviceName);
      return json({ ...tokens, user: await toMeView(user.id) });
    },
    method: "POST",
    path: "/auth/apple",
  },
  {
    auth: false,
    async handler({ request }) {
      const body = await readJson(request, googleBodySchema);
      const google = await verifiedGoogleIdentity(body.idToken);
      const email = google.email && google.emailVerified ? google.email : null;
      const user = await resolveProviderUser("google", google.sub, email ? { address: email, linkable: googleOwnsEmail(google) } : null, body.onboarding === true);
      if (google.name) {
        await fillProfileDetails(user.id, { name: google.name });
      }
      const tokens = await issueTokens(user.id, body.deviceName);
      return json({ ...tokens, user: await toMeView(user.id) });
    },
    method: "POST",
    path: "/auth/google",
  },
  { auth: false, handler: startEmailSignIn, method: "POST", path: "/auth/email/start" },
  { auth: false, handler: verifyEmailSignIn, method: "POST", path: "/auth/email/verify" },
  { auth: false, handler: passwordSignIn, method: "POST", path: "/auth/password" },
  {
    auth: false,
    async handler({ request }) {
      const body = await readJson(request, z.object({ refreshToken: z.string().min(1) }));
      return json(await rotateRefreshToken(body.refreshToken));
    },
    method: "POST",
    path: "/auth/refresh",
  },
  {
    auth: false,
    async handler({ request }) {
      const body = await readJson(request, z.object({ refreshToken: z.string().min(1) }));
      await revokeRefreshToken(body.refreshToken);
      return noContent();
    },
    method: "POST",
    path: "/auth/logout",
  },
];
