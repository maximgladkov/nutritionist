import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, beforeEach, describe, it } from "node:test";
import { OuraError, type OuraClient, type OuraCollections, type OuraTokens } from "../oura.ts";
import { prisma } from "../prisma.ts";
import { setApiDeps } from "./deps.ts";
import { api, closeDatabase, flushBackground, installFakes, resetDatabase, signIn, type Session } from "./test/harness.ts";

const RETURN_URL = "heroui-native-app://linked-accounts";
const TODAY = "2026-11-23";
const NOW = new Date(`${TODAY}T12:00:00Z`);
const SECRET = "oura-test-secret";

process.env.OURA_CLIENT_ID = "oura-test-client";
process.env.OURA_CLIENT_SECRET = SECRET;
process.env.OURA_WEBHOOK_TOKEN = "hook-token";

// A fake Oura account.
const oura = {
  collections: { daily_activity: [], daily_readiness: [], daily_sleep: [], sleep: [] } as { [K in keyof OuraCollections]: OuraCollections[K][] },
  issued: 0,
  // Tokens Oura still accepts; refresh tokens work once.
  liveAccess: new Set<string>(),
  liveRefresh: new Set<string>(),
  listCalls: 0,
  forbidden: false,
  // Oura turns down our client (a wrong or rotated secret).
  rejectClient: false,
  refreshCalls: 0,
  revoked: [] as string[],
};

function issue(): OuraTokens {
  oura.issued += 1;
  const tokens = { accessToken: `access-${oura.issued}`, expiresIn: 86_400, refreshToken: `refresh-${oura.issued}` };
  oura.liveAccess.add(tokens.accessToken);
  oura.liveRefresh.add(tokens.refreshToken);
  return tokens;
}

const fakeOura: OuraClient = {
  authorizeUrl: ({ redirectUri, state }) => `https://cloud.ouraring.com/oauth/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
  configured: () => true,
  async exchangeCode({ code }) {
    if (code !== "good-code") throw new OuraError("Oura 400: invalid_grant", 400, "invalid_grant");
    return issue();
  },
  async list(token, collection) {
    oura.listCalls += 1;
    if (!oura.liveAccess.has(token)) throw new OuraError("Oura 401: Invalid Access Token", 401, "invalid_token");
    if (oura.forbidden) throw new OuraError("Oura 403: subscription expired", 403);
    return oura.collections[collection] as never;
  },
  async personalInfo() {
    return { id: "oura-user-1" };
  },
  async refresh(refreshToken) {
    oura.refreshCalls += 1;
    if (oura.rejectClient) throw new OuraError("Oura 401: Invalid Client ID", 401, "invalid_client");
    if (!oura.liveRefresh.delete(refreshToken)) throw new OuraError("Oura 400: Token Already Used Or Revoked", 400, "invalid_grant");
    return issue();
  },
  async revoke(token) {
    oura.revoked.push(token);
  },
};

let session: Session;

beforeEach(async () => {
  installFakes();
  oura.collections = {
    daily_activity: [
      { active_calories: 520, day: TODAY, score: 81, steps: 9100, total_calories: 2650 },
      { active_calories: 0, day: "2026-11-22", score: null, steps: 0, total_calories: 1700 },
      { active_calories: 999, day: "2026-11-24", steps: 1 },
    ],
    daily_readiness: [{ day: TODAY, score: 77 }],
    daily_sleep: [{ day: TODAY, score: 84 }],
    sleep: [
      { day: TODAY, total_sleep_duration: 26_000, type: "long_sleep" },
      { day: TODAY, total_sleep_duration: 1_800, type: "sleep" },
      { day: TODAY, total_sleep_duration: 9_000, type: "deleted" },
      { day: "2026-11-22", total_sleep_duration: 2_400, type: "sleep" },
    ],
  };
  oura.issued = 0;
  oura.liveAccess.clear();
  oura.liveRefresh.clear();
  oura.listCalls = 0;
  oura.forbidden = false;
  oura.rejectClient = false;
  oura.refreshCalls = 0;
  oura.revoked = [];
  setApiDeps({ now: () => NOW, oura: fakeOura });
  await resetDatabase();
  session = await signIn("oura@example.com");
});
after(closeDatabase);

async function connect(): Promise<void> {
  const started = await api("POST", "/integrations/oura/connect", { body: { returnUrl: RETURN_URL }, token: session.accessToken });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const state = new URL(started.body.authorizeUrl as string).searchParams.get("state");
  assert.ok(state);
  const callback = await api("GET", `/integrations/oura/callback?code=good-code&state=${state}`);
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get("location"), `${RETURN_URL}?oura=connected`);
  await flushBackground();
}

function sign(body: string, timestamp: string): string {
  return createHmac("sha256", SECRET).update(timestamp + body).digest("hex").toUpperCase();
}

describe("Oura", () => {
  it("connects, keeps the tokens sealed, and brings in the month", async () => {
    await connect();
    const row = await prisma.ouraConnection.findUniqueOrThrow({ where: { userId: session.userId } });
    assert.equal(row.status, "connected");
    assert.equal(row.ouraUserId, "oura-user-1");
    assert.equal(row.state, null);
    assert.ok(row.accessToken && !row.accessToken.includes("access-1"), "the access token is sealed");
    assert.ok(row.refreshToken && !row.refreshToken.includes("refresh-1"), "the refresh token is sealed");

    const status = await api("GET", "/integrations", { token: session.accessToken });
    assert.equal(status.body.oura.status, "connected");
    assert.equal(status.body.oura.lastSyncedAt, NOW.toISOString());

    const day = await api("GET", `/diary/days/${TODAY}`, { token: session.accessToken });
    assert.deepEqual(day.body.activity, { activeKcal: 520, steps: 9100 });
    // Main sleep only; the nap and the deleted sleep don't count when there was a night's sleep.
    assert.deepEqual(day.body.oura, { activityScore: 81, readinessScore: 77, sleepScore: 84, sleepSeconds: 26_000, totalKcal: 2650 });

    const before = await api("GET", "/diary/days/2026-11-22", { token: session.accessToken });
    assert.equal(before.body.activity, null, "a day the ring wasn't worn adds no steps or burn");
    assert.equal(before.body.oura.sleepSeconds, 2_400, "a nap counts when there was no night's sleep");
    assert.equal(await prisma.ouraDay.count({ where: { date: "2026-11-24" } }), 0, "future days are left out");
  });

  it("keeps the ring's numbers when Apple Health syncs the same day", async () => {
    await connect();
    const saved = await api("PUT", "/me/activity", {
      body: { days: [{ activeKcal: 300, date: TODAY, steps: 4000 }, { activeKcal: 210, date: "2026-11-22", steps: 3500 }] },
      token: session.accessToken,
    });
    assert.equal(saved.status, 200);
    const today = await api("GET", `/diary/days/${TODAY}`, { token: session.accessToken });
    assert.deepEqual(today.body.activity, { activeKcal: 520, steps: 9100 });
    const before = await api("GET", "/diary/days/2026-11-22", { token: session.accessToken });
    assert.deepEqual(before.body.activity, { activeKcal: 210, steps: 3500 }, "Apple Health fills days without the ring");
  });

  it("syncs on open at most every few minutes, unless asked", async () => {
    await connect();
    const calls = oura.listCalls;
    const skipped = await api("POST", "/integrations/oura/sync", { token: session.accessToken });
    assert.equal(skipped.body.result, "skipped");
    assert.equal(oura.listCalls, calls);
    const forced = await api("POST", "/integrations/oura/sync", { body: { force: true }, token: session.accessToken });
    assert.equal(forced.body.result, "synced");
    assert.equal(oura.listCalls, calls + 4);
  });

  it("refreshes a token that ran out, once, and stores the new pair", async () => {
    await connect();
    // Oura stops accepting the access token before we think it expires.
    oura.liveAccess.clear();
    const synced = await api("POST", "/integrations/oura/sync", { body: { force: true }, token: session.accessToken });
    assert.equal(synced.body.result, "synced");
    assert.equal(oura.refreshCalls, 1);
    const row = await prisma.ouraConnection.findUniqueOrThrow({ where: { userId: session.userId } });
    assert.equal(row.status, "connected");

    // And again, now with the second pair: the first refresh token is spent, the second works.
    oura.liveAccess.clear();
    const again = await api("POST", "/integrations/oura/sync", { body: { force: true }, token: session.accessToken });
    assert.equal(again.body.result, "synced");
    assert.equal(oura.refreshCalls, 2);
  });

  it("asks to connect again when Oura turns the refresh token down", async () => {
    await connect();
    oura.liveAccess.clear();
    oura.liveRefresh.clear();
    const synced = await api("POST", "/integrations/oura/sync", { body: { force: true }, token: session.accessToken });
    assert.equal(synced.body.result, "expired");
    assert.equal(synced.body.oura.status, "expired");
    const refused = await api("POST", "/integrations/oura/sync", { body: { force: true }, token: session.accessToken });
    assert.equal(refused.status, 409);
  });

  it("keeps the link when Oura turns down our client rather than the user's token", async () => {
    await connect();
    oura.liveAccess.clear();
    oura.rejectClient = true;
    const synced = await api("POST", "/integrations/oura/sync", { body: { force: true }, token: session.accessToken });
    assert.equal(synced.body.result, "failed");
    assert.equal(synced.body.oura.status, "connected");
    assert.equal(synced.body.oura.syncError, "failed");
  });

  it("stays connected when Oura refuses the data (membership)", async () => {
    await connect();
    oura.forbidden = true;
    const synced = await api("POST", "/integrations/oura/sync", { body: { force: true }, token: session.accessToken });
    assert.equal(synced.body.result, "forbidden");
    assert.equal(synced.body.oura.status, "connected");
    assert.equal(synced.body.oura.syncError, "forbidden");
  });

  it("handles a turned-down or stale sign-in", async () => {
    const stale = await api("GET", "/integrations/oura/callback?code=good-code&state=nope");
    assert.equal(stale.status, 200);
    assert.match(String(stale.body), /expired/);

    const started = await api("POST", "/integrations/oura/connect", { body: { returnUrl: RETURN_URL }, token: session.accessToken });
    const state = new URL(started.body.authorizeUrl as string).searchParams.get("state");
    const denied = await api("GET", `/integrations/oura/callback?error=access_denied&state=${state}`);
    assert.equal(denied.headers.get("location"), `${RETURN_URL}?oura=cancelled`);
    const status = await api("GET", "/integrations", { token: session.accessToken });
    assert.equal(status.body.oura.status, "disconnected");

    const bad = await api("POST", "/integrations/oura/connect", { body: { returnUrl: "https://evil.example" }, token: session.accessToken });
    assert.equal(bad.status, 400);
  });

  it("answers Oura's webhook check and syncs on a signed notification", async () => {
    const check = await api("GET", "/integrations/oura/webhook?verification_token=hook-token&challenge=abc");
    assert.deepEqual(check.body, { challenge: "abc" });
    const wrong = await api("GET", "/integrations/oura/webhook?verification_token=nope&challenge=abc");
    assert.equal(wrong.status, 401);

    await connect();
    await prisma.ouraDay.deleteMany({});
    const body = JSON.stringify({ data_type: "daily_activity", event_type: "update", object_id: "x", user_id: "oura-user-1" });
    const unsigned = await api("POST", "/integrations/oura/webhook", { headers: { "x-oura-signature": "00", "x-oura-timestamp": "1" }, raw: body });
    assert.equal(unsigned.status, 401);
    const timestamp = "1764000000";
    const signed = await api("POST", "/integrations/oura/webhook", {
      headers: { "content-type": "application/json", "x-oura-signature": sign(body, timestamp), "x-oura-timestamp": timestamp },
      raw: body,
    });
    assert.equal(signed.status, 204);
    await flushBackground();
    assert.ok(await prisma.ouraDay.findUnique({ where: { userId_date: { date: TODAY, userId: session.userId } } }));
  });

  it("disconnects: revokes the token and forgets the sleep and readiness", async () => {
    await connect();
    const removed = await api("DELETE", "/integrations/oura", { token: session.accessToken });
    assert.equal(removed.status, 204);
    assert.deepEqual(oura.revoked, ["access-1"]);
    assert.equal(await prisma.ouraConnection.count(), 0);
    assert.equal(await prisma.ouraDay.count(), 0);
    const day = await api("GET", `/diary/days/${TODAY}`, { token: session.accessToken });
    assert.equal(day.body.oura, null);
    assert.deepEqual(day.body.activity, { activeKcal: 520, steps: 9100 }, "steps and burn already counted stay");
  });

  it("revokes the Oura token when the account is deleted", async () => {
    await connect();
    const token = [...oura.liveAccess].at(-1);
    assert.equal((await api("DELETE", "/me", { token: session.accessToken })).status, 204);
    assert.ok(oura.revoked.includes(token ?? ""), "token revoked");
    assert.equal(await prisma.ouraConnection.count(), 0);
  });
});
