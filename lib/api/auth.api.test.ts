import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "../prisma.ts";
import { getUserFromRequest } from "../session.ts";
import { setApiDeps } from "./deps.ts";
import { hashReviewPassword } from "./review-accounts.ts";
import { REFRESH_REUSE_GRACE_SECONDS } from "./tokens.ts";
import { api, closeDatabase, emails, installFakes, resetDatabase, signIn } from "./test/harness.ts";

before(async () => {
  installFakes();
  await resetDatabase();
});
after(closeDatabase);

// Moves the API's clock forward; it never goes back, so later tests just run a little "later".
let clockOffsetMs = 0;
function advanceClock(ms: number): void {
  clockOffsetMs += ms;
  setApiDeps({ now: () => new Date(Date.now() + clockOffsetMs) });
}

describe("email code sign-in", () => {
  it("creates an account and returns tokens plus the profile", async () => {
    const start = await api("POST", "/auth/email/start", { body: { email: "New.Person@Example.com" } });
    assert.equal(start.status, 204);
    const message = emails.at(-1);
    assert.equal(message?.email, "new.person@example.com");
    assert.match(message?.code ?? "", /^\d{6}$/);

    const verified = await api("POST", "/auth/email/verify", {
      body: { code: message?.code, deviceName: "iPhone", email: "new.person@example.com" },
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.tokenType, "Bearer");
    assert.equal(verified.body.expiresIn, 900);
    assert.equal(verified.body.user.email, "new.person@example.com");
    assert.deepEqual(verified.body.user.linkedChannels, ["email"]);

    const me = await api("GET", "/me", { token: verified.body.accessToken });
    assert.equal(me.status, 200);
    assert.equal(me.body.id, verified.body.user.id);
  });

  it("signs an existing email into the same account", async () => {
    const first = await signIn("repeat@example.com");
    const second = await signIn("repeat@example.com");
    assert.equal(second.userId, first.userId);
    assert.equal(await prisma.user.count({ where: { email: "repeat@example.com" } }), 1);
  });

  it("rejects a wrong code and locks the code after five attempts", async () => {
    await api("POST", "/auth/email/start", { body: { email: "guess@example.com" } });
    const code = emails.at(-1)?.code ?? "";
    const wrong = code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await api("POST", "/auth/email/verify", { body: { code: wrong, email: "guess@example.com" } });
      assert.equal(result.status, 401);
      assert.equal(result.body.error.code, "unauthorized");
    }
    const locked = await api("POST", "/auth/email/verify", { body: { code, email: "guess@example.com" } });
    assert.equal(locked.status, 401, "the right code no longer works once the attempts are used up");
  });

  it("does not accept a code twice", async () => {
    await api("POST", "/auth/email/start", { body: { email: "once@example.com" } });
    const code = emails.at(-1)?.code;
    const first = await api("POST", "/auth/email/verify", { body: { code, email: "once@example.com" } });
    assert.equal(first.status, 200);
    const second = await api("POST", "/auth/email/verify", { body: { code, email: "once@example.com" } });
    assert.equal(second.status, 401);
  });

  it("rate limits code requests per email", async () => {
    for (let index = 0; index < 5; index += 1) {
      assert.equal((await api("POST", "/auth/email/start", { body: { email: "spam@example.com" } })).status, 204);
    }
    const limited = await api("POST", "/auth/email/start", { body: { email: "spam@example.com" } });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, "too_many_requests");
  });

  it("validates the email and code format", async () => {
    const badEmail = await api("POST", "/auth/email/start", { body: { email: "not-an-email" } });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.body.error.code, "invalid_request");
    const badCode = await api("POST", "/auth/email/verify", { body: { code: "12", email: "a@example.com" } });
    assert.equal(badCode.status, 400);
  });
});

describe("review account password sign-in", () => {
  const password = "correct horse battery";
  let previous: string | undefined;

  before(async () => {
    previous = process.env.REVIEW_ACCOUNTS;
    const hash = await hashReviewPassword(password);
    const other = await hashReviewPassword("another one");
    process.env.REVIEW_ACCOUNTS = `Review@Example.com:${hash}, locked@example.com:${hash},second@example.com:${other}`;
  });
  after(() => {
    if (previous === undefined) delete process.env.REVIEW_ACCOUNTS;
    else process.env.REVIEW_ACCOUNTS = previous;
  });

  it("asks a review account for its password instead of sending a code", async () => {
    const sent = emails.length;
    const start = await api("POST", "/auth/email/start", { body: { email: " review@example.com " } });
    assert.equal(start.status, 200);
    assert.deepEqual(start.body, { method: "password" });
    assert.equal(emails.length, sent, "no code is emailed");
  });

  it("signs the review account in with the right password, like an email code does", async () => {
    const result = await api("POST", "/auth/password", {
      body: { deviceName: "iPhone", email: "REVIEW@example.com", password },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.tokenType, "Bearer");
    assert.equal(result.body.user.email, "review@example.com");
    assert.deepEqual(result.body.user.linkedChannels, ["email"]);
    assert.equal((await api("GET", "/me", { token: result.body.accessToken })).status, 200);
    const refreshed = await api("POST", "/auth/refresh", { body: { refreshToken: result.body.refreshToken } });
    assert.equal(refreshed.status, 200);

    const again = await api("POST", "/auth/password", { body: { email: "review@example.com", password } });
    assert.equal(again.body.user.id, result.body.user.id, "the same account every time");
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "review@example.com" } });
    assert.ok(user.emailVerified);
  });

  it("rejects a wrong password, and another review account's password", async () => {
    const wrong = await api("POST", "/auth/password", { body: { email: "review@example.com", password: "nope" } });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error.code, "unauthorized");
    assert.equal(wrong.body.accessToken, undefined);
    const swapped = await api("POST", "/auth/password", { body: { email: "review@example.com", password: "another one" } });
    assert.equal(swapped.status, 401);
    const second = await api("POST", "/auth/password", { body: { email: "second@example.com", password: "another one" } });
    assert.equal(second.status, 200);
  });

  it("never lets an email outside the list use a password", async () => {
    await signIn("regular@example.com");
    const result = await api("POST", "/auth/password", { body: { email: "regular@example.com", password } });
    assert.equal(result.status, 401);
    assert.equal(result.body.error.message, "That email or password is not correct.");
    const missing = await api("POST", "/auth/password", { body: { email: "nobody@example.com", password } });
    assert.equal(missing.status, 401);
    assert.equal(await prisma.user.count({ where: { email: "nobody@example.com" } }), 0);
  });

  it("stops accepting passwords after ten failures in fifteen minutes", async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const result = await api("POST", "/auth/password", { body: { email: "locked@example.com", password: "guess" } });
      assert.equal(result.status, 401);
    }
    const limited = await api("POST", "/auth/password", { body: { email: "locked@example.com", password } });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, "too_many_requests");
  });

  it("keeps email codes working for everyone else, and failures never become usable codes", async () => {
    const start = await api("POST", "/auth/email/start", { body: { email: "normal@example.com" } });
    assert.equal(start.status, 204);
    const code = emails.at(-1)?.code;
    assert.equal(emails.at(-1)?.email, "normal@example.com");
    const verified = await api("POST", "/auth/email/verify", { body: { code, email: "normal@example.com" } });
    assert.equal(verified.status, 200);
    const bogus = await api("POST", "/auth/email/verify", { body: { code: "123456", email: "locked@example.com" } });
    assert.equal(bogus.status, 401);
    assert.equal(bogus.body.error.message, "That code expired. Request a new one.");
  });

  it("does nothing special when no review accounts are configured", async () => {
    const saved = process.env.REVIEW_ACCOUNTS;
    delete process.env.REVIEW_ACCOUNTS;
    try {
      assert.equal((await api("POST", "/auth/email/start", { body: { email: "review@example.com" } })).status, 204);
      const result = await api("POST", "/auth/password", { body: { email: "review@example.com", password } });
      assert.equal(result.status, 401);
    } finally {
      process.env.REVIEW_ACCOUNTS = saved;
    }
  });
});

describe("tokens", () => {
  it("requires a valid bearer token on protected routes", async () => {
    assert.equal((await api("GET", "/me")).status, 401);
    const garbage = await api("GET", "/me", { token: "not-a-token" });
    assert.equal(garbage.status, 401);
  });

  it("rotates refresh tokens and revokes every session when an old one is reused after the grace window", async () => {
    const session = await signIn("rotate@example.com");
    const refreshed = await api("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.body.refreshToken, session.refreshToken);
    assert.equal((await api("GET", "/me", { token: refreshed.body.accessToken })).status, 200);

    advanceClock((REFRESH_REUSE_GRACE_SECONDS + 1) * 1000);
    const reused = await api("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } });
    assert.equal(reused.status, 401, "a rotated token cannot be used again");
    const afterReuse = await api("POST", "/auth/refresh", { body: { refreshToken: refreshed.body.refreshToken } });
    assert.equal(afterReuse.status, 401, "reuse revokes the newer token too");
  });

  it("gives a just-rotated token a fresh pair inside the grace window and keeps its successor", async () => {
    const session = await signIn("grace@example.com");
    const first = await api("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } });
    assert.equal(first.status, 200);

    advanceClock(30_000);
    const again = await api("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } });
    assert.equal(again.status, 200, "a reuse within the window is not treated as theft");
    assert.notEqual(again.body.refreshToken, first.body.refreshToken);
    assert.equal((await api("GET", "/me", { token: again.body.accessToken })).status, 200);

    const fromFirst = await api("POST", "/auth/refresh", { body: { refreshToken: first.body.refreshToken } });
    assert.equal(fromFirst.status, 200, "the first successor still works");
    const fromAgain = await api("POST", "/auth/refresh", { body: { refreshToken: again.body.refreshToken } });
    assert.equal(fromAgain.status, 200, "so does the pair the reuse got");
  });

  it("gives both of two concurrent refreshes with one token a pair", async () => {
    const session = await signIn("concurrent@example.com");
    const [a, b] = await Promise.all([
      api("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } }),
      api("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } }),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: a.body.refreshToken } })).status, 200);
    assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: b.body.refreshToken } })).status, 200);
  });

  it("gives no grace to a logged-out token or one revoked by a reuse alarm", async () => {
    const loggedOut = await signIn("grace-logout@example.com");
    assert.equal((await api("POST", "/auth/logout", { body: { refreshToken: loggedOut.refreshToken } })).status, 204);
    assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: loggedOut.refreshToken } })).status, 401);

    const stolen = await signIn("grace-alarm@example.com");
    const other = await signIn("grace-alarm@example.com");
    const rotated = await api("POST", "/auth/refresh", { body: { refreshToken: stolen.refreshToken } });
    assert.equal(rotated.status, 200);
    advanceClock((REFRESH_REUSE_GRACE_SECONDS + 1) * 1000);
    assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: stolen.refreshToken } })).status, 401);
    // The alarm just revoked `other`; presenting it right away must not get grace.
    assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: other.refreshToken } })).status, 401);
    assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: rotated.body.refreshToken } })).status, 401);
  });

  it("logs out by revoking the refresh token", async () => {
    const session = await signIn("logout@example.com");
    assert.equal((await api("POST", "/auth/logout", { body: { refreshToken: session.refreshToken } })).status, 204);
    assert.equal((await api("POST", "/auth/refresh", { body: { refreshToken: session.refreshToken } })).status, 401);
  });

  it("authenticates the eve chat channel with the same bearer token", async () => {
    const session = await signIn("chat@example.com");
    const user = await getUserFromRequest(
      new Request("http://localhost/eve/v1/session", { headers: { authorization: `Bearer ${session.accessToken}` } }),
    );
    assert.equal(user?.id, session.userId);
  });

  it("rejects Telegram init data when the bot is not configured", async () => {
    const result = await api("GET", "/me", { headers: { "x-telegram-init-data": "query_id=1&hash=abc" } });
    assert.equal(result.status, 401);
  });
});

describe("routing", () => {
  it("answers CORS preflight", async () => {
    const result = await api("OPTIONS", "/me");
    assert.equal(result.status, 204);
    assert.equal(result.headers.get("access-control-allow-origin"), "*");
    assert.match(result.headers.get("access-control-allow-headers") ?? "", /authorization/);
  });

  it("returns 404 for unknown endpoints and 405 for the wrong method", async () => {
    const missing = await api("GET", "/nope");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, "not_found");
    const wrongMethod = await api("DELETE", "/auth/refresh");
    assert.equal(wrongMethod.status, 405);
  });

  it("rejects bodies that are not JSON", async () => {
    const result = await api("POST", "/auth/email/start", { headers: { "content-type": "application/json" }, raw: "{oops" });
    assert.equal(result.status, 400);
    assert.equal(result.body.error.message, "Send a JSON body.");
  });
});
