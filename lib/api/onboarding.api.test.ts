import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { hashReviewPassword } from "./review-accounts.ts";
import { api, appleToken, closeDatabase, emails, installFakes, resetDatabase, signIn } from "./test/harness.ts";

before(async () => {
  installFakes();
  await resetDatabase();
});
after(closeDatabase);

async function emailSignIn(email: string, onboarding?: boolean) {
  await api("POST", "/auth/email/start", { body: { email } });
  const code = emails.filter((entry) => entry.email === email).at(-1)?.code;
  const verified = await api("POST", "/auth/email/verify", { body: { code, email, onboarding } });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return verified.body;
}

describe("onboarding", () => {
  it("is pending for a new email account made by an app that has it", async () => {
    const result = await emailSignIn("new-onboarding@example.com", true);
    assert.equal(result.user.preferences.onboarding, "pending");
    const me = await api("GET", "/me", { token: result.accessToken });
    assert.equal(me.body.preferences.onboarding, "pending");
  });

  it("is never pending for an account that already exists", async () => {
    const existing = await signIn("settled@example.com");
    const again = await emailSignIn("settled@example.com", true);
    assert.equal(again.user.id, existing.userId);
    assert.equal(again.user.preferences.onboarding, undefined);
  });

  it("is never pending for an account made by an older app", async () => {
    const result = await emailSignIn("older-app@example.com");
    assert.equal(result.user.preferences.onboarding, undefined);
  });

  it("is pending for a new Apple account, and not for a returning one", async () => {
    const first = await api("POST", "/auth/apple", {
      body: { identityToken: appleToken({ email: "apple-new@icloud.com", emailVerified: true, sub: "apple-onb-1" }), onboarding: true },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.user.preferences.onboarding, "pending");

    const owner = await signIn("apple-owner@example.com");
    const linked = await api("POST", "/auth/apple", {
      body: { identityToken: appleToken({ email: "apple-owner@example.com", emailVerified: true, sub: "apple-onb-2" }), onboarding: true },
    });
    assert.equal(linked.body.user.id, owner.userId);
    assert.equal(linked.body.user.preferences.onboarding, undefined);
  });

  it("is finished with PATCH /me, keeping the other preferences", async () => {
    const result = await emailSignIn("finisher@example.com", true);
    const token = result.accessToken;
    await api("PATCH", "/me", { body: { preferences: { nutrientOrder: ["fat", "kcal", "protein", "carbs"] } }, token });
    const done = await api("PATCH", "/me", { body: { preferences: { activityLevel: "active", onboarding: "done" } }, token });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.preferences.onboarding, "done");
    assert.equal(done.body.preferences.activityLevel, "active");
    assert.equal(done.body.preferences.nutrientOrder[0], "fat");
  });

  it("rejects unknown onboarding and activity values", async () => {
    const { accessToken: token } = await signIn("bad-values@example.com");
    assert.equal((await api("PATCH", "/me", { body: { preferences: { onboarding: "skipped" } }, token })).status, 400);
    assert.equal((await api("PATCH", "/me", { body: { preferences: { activityLevel: "couch" } }, token })).status, 400);
  });

  describe("review accounts", () => {
    let previous: string | undefined;
    before(async () => {
      previous = process.env.REVIEW_ACCOUNTS;
      process.env.REVIEW_ACCOUNTS = `reviewer@example.com:${await hashReviewPassword("secret words")}`;
    });
    after(() => {
      if (previous === undefined) delete process.env.REVIEW_ACCOUNTS;
      else process.env.REVIEW_ACCOUNTS = previous;
    });

    it("never start onboarding, even when the password makes the account", async () => {
      const result = await api("POST", "/auth/password", {
        body: { email: "reviewer@example.com", onboarding: true, password: "secret words" },
      });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.user.preferences.onboarding, undefined);
    });
  });
});
