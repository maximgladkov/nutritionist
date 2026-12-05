import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { verifyGoogleIdToken } from "./google.ts";
import { api, appleToken, closeDatabase, googleToken, installFakes, resetDatabase, signIn } from "./test/harness.ts";

before(async () => {
  installFakes();
  await resetDatabase();
});
after(closeDatabase);

async function googleSignIn(identity: Parameters<typeof googleToken>[0], onboarding?: boolean) {
  return api("POST", "/auth/google", { body: { idToken: googleToken(identity), onboarding } });
}

describe("Sign in with Google", () => {
  it("creates an account on first sign-in and reuses it afterwards", async () => {
    const first = await googleSignIn({ email: "kira@gmail.com", emailVerified: true, name: "Kira", sub: "google-1" }, true);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.user.name, "Kira");
    assert.equal(first.body.user.email, "kira@gmail.com");
    assert.deepEqual(first.body.user.linkedChannels, ["email", "google"]);
    assert.equal(first.body.user.preferences.onboarding, "pending");

    const again = await googleSignIn({ email: "kira@gmail.com", emailVerified: true, name: "Kira G", sub: "google-1" });
    assert.equal(again.body.user.id, first.body.user.id);
    assert.equal(again.body.user.name, "Kira", "a name already there is kept");
    assert.equal((await api("GET", "/me", { token: again.body.accessToken })).status, 200);
  });

  it("joins an existing account with the same Gmail or Workspace address", async () => {
    const gmailUser = await signIn("same-google@gmail.com");
    const gmail = await googleSignIn({ email: "same-google@gmail.com", emailVerified: true, sub: "google-2" });
    assert.equal(gmail.body.user.id, gmailUser.userId);
    assert.deepEqual(gmail.body.user.linkedChannels, ["email", "google"]);

    const workUser = await signIn("kira@work.example");
    const work = await googleSignIn({ email: "kira@work.example", emailVerified: true, hostedDomain: "work.example", sub: "google-5" });
    assert.equal(work.body.user.id, workUser.userId);
  });

  it("keeps a Google account with another provider's address apart from that address's account", async () => {
    const emailUser = await signIn("kira@outlook.example");
    const google = await googleSignIn({ email: "kira@outlook.example", emailVerified: true, sub: "google-6" });
    assert.equal(google.status, 200);
    assert.notEqual(google.body.user.id, emailUser.userId);
    assert.equal(google.body.user.email, null);
  });

  it("never joins an account by an unverified email", async () => {
    const emailUser = await signIn("unverified-google@example.com");
    const google = await googleSignIn({ email: "unverified-google@example.com", emailVerified: false, sub: "google-3" });
    assert.equal(google.status, 200);
    assert.notEqual(google.body.user.id, emailUser.userId);
    assert.equal(google.body.user.email, null);
  });

  it("finds an Apple account by its email too", async () => {
    const apple = await api("POST", "/auth/apple", { body: { identityToken: appleToken({ email: "both@gmail.com", emailVerified: true, sub: "apple-g" }) } });
    const google = await googleSignIn({ email: "both@gmail.com", emailVerified: true, sub: "google-4" });
    assert.equal(google.body.user.id, apple.body.user.id);
  });

  it("rejects tokens that fail verification", async () => {
    const result = await api("POST", "/auth/google", { body: { idToken: "forged-token-that-is-long-enough" } });
    assert.equal(result.status, 401);
  });
});

describe("linked Google accounts", () => {
  it("adds Google to an email account and refuses one owned by someone else", async () => {
    const user = await signIn("link-google@example.com");
    const linked = await api("POST", "/me/linked-channels/google", { body: { idToken: googleToken({ sub: "google-10" }) }, token: user.accessToken });
    assert.equal(linked.status, 201, JSON.stringify(linked.body));
    assert.deepEqual(linked.body.linkedChannels, ["email", "google"]);

    const other = await signIn("link-google-other@example.com");
    const taken = await api("POST", "/me/linked-channels/google", { body: { idToken: googleToken({ sub: "google-10" }) }, token: other.accessToken });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error.code, "already_linked");

    // Email is still there, so Google can go.
    const unlinked = await api("DELETE", "/me/linked-channels/google", { token: user.accessToken });
    assert.equal(unlinked.status, 200);
    assert.deepEqual(unlinked.body.linkedChannels, ["email"]);
  });

  it("keeps Google when it's the only way to sign in", async () => {
    const googleOnly = await googleSignIn({ sub: "google-only" });
    const last = await api("DELETE", "/me/linked-channels/google", { token: googleOnly.body.accessToken });
    assert.equal(last.status, 409);
    assert.equal(last.body.error.code, "last_sign_in_method");
  });
});

describe("Google ID token verification", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), alg: "RS256", kid: "google-kid", use: "sig" };
  const realFetch = globalThis.fetch;
  const realClientIds = process.env.GOOGLE_CLIENT_IDS;

  function token(claims: Record<string, unknown>, kid = "google-kid"): string {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", kid })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
    return `${header}.${payload}.${signature}`;
  }

  const valid = {
    aud: "web-client.apps.googleusercontent.com",
    email: "Kira@Gmail.com",
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 600,
    iss: "https://accounts.google.com",
    name: "Kira Habits",
    sub: "1098765",
  };

  before(() => {
    process.env.GOOGLE_CLIENT_IDS = "web-client.apps.googleusercontent.com, ios-client.apps.googleusercontent.com";
    globalThis.fetch = (async () => new Response(JSON.stringify({ keys: [jwk] }))) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
    if (realClientIds === undefined) delete process.env.GOOGLE_CLIENT_IDS;
    else process.env.GOOGLE_CLIENT_IDS = realClientIds;
  });

  it("accepts a correctly signed token for one of our clients", async () => {
    assert.deepEqual(await verifyGoogleIdToken(token(valid)), {
      email: "kira@gmail.com",
      emailVerified: true,
      hostedDomain: null,
      name: "Kira Habits",
      sub: "1098765",
    });
    const ios = await verifyGoogleIdToken(token({ ...valid, aud: "ios-client.apps.googleusercontent.com", iss: "accounts.google.com" }));
    assert.equal(ios.sub, "1098765");
  });

  it("rejects other apps, expired tokens, other issuers and bad signatures", async () => {
    await assert.rejects(verifyGoogleIdToken(token({ ...valid, aud: "someone-else.apps.googleusercontent.com" })), /another app/);
    await assert.rejects(verifyGoogleIdToken(token({ ...valid, exp: 1 })), /expired/);
    await assert.rejects(verifyGoogleIdToken(token({ ...valid, iss: "https://evil.example" })), /issuer/);
    await assert.rejects(verifyGoogleIdToken(token(valid, "unknown-kid")), /signing key/);
    const tampered = token(valid).split(".");
    tampered[1] = Buffer.from(JSON.stringify({ ...valid, sub: "someone-else" })).toString("base64url");
    await assert.rejects(verifyGoogleIdToken(tampered.join(".")), /signature/);
  });
});
