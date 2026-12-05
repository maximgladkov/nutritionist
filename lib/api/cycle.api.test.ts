import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mergeUsers } from "../identity.ts";
import { prisma } from "../prisma.ts";
import { shiftYmd } from "../timezone.ts";
import { api, closeDatabase, installFakes, resetDatabase, signIn, type Session } from "./test/harness.ts";

let kira: Session;
let other: Session;
let today: string;

async function view(session: Session) {
  const result = await api("GET", "/me/cycle", { token: session.accessToken });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}

before(async () => {
  installFakes();
  await resetDatabase();
  kira = await signIn("kira-cycle@example.com");
  other = await signIn("other-cycle@example.com");
  today = (await view(kira)).today;
});
after(closeDatabase);

describe("cycle", () => {
  it("starts with nothing set up", async () => {
    const body = await view(kira);
    assert.equal(body.settings, null);
    assert.deepEqual(body.periods, []);
    assert.deepEqual(body.days, []);
  });

  it("sets up the usual lengths and checks them", async () => {
    const result = await api("PUT", "/me/cycle/settings", {
      body: { cycleLength: 29, periodLength: 5 },
      token: kira.accessToken,
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.settings, { cycleLength: 29, periodLength: 5 });
    for (const body of [
      { cycleLength: 19, periodLength: 5 },
      { cycleLength: 46, periodLength: 5 },
      { cycleLength: 28, periodLength: 1 },
      { cycleLength: 28, periodLength: 11 },
    ]) {
      const bad = await api("PUT", "/me/cycle/settings", { body, token: kira.accessToken });
      assert.equal(bad.status, 400, JSON.stringify(body));
    }
  });

  it("adds period starts, together and one at a time, without doubling", async () => {
    const earlier = shiftYmd(today, -40);
    const last = shiftYmd(today, -11);
    const added = await api("POST", "/me/cycle/periods", {
      body: { source: "health", starts: [earlier, last] },
      token: kira.accessToken,
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const again = await api("PUT", `/me/cycle/periods/${last}`, { body: {}, token: kira.accessToken });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.deepEqual(again.body.period, { source: "health", start: last });
    const periods = (await view(kira)).periods;
    assert.deepEqual(
      periods.map((period: { start: string }) => period.start),
      [earlier, last]
    );
  });

  it("refuses a start that hasn't come yet", async () => {
    const result = await api("PUT", `/me/cycle/periods/${shiftYmd(today, 3)}`, { body: {}, token: kira.accessToken });
    assert.equal(result.status, 400);
    const many = await api("POST", "/me/cycle/periods", {
      body: { starts: [shiftYmd(today, 5)] },
      token: kira.accessToken,
    });
    assert.equal(many.status, 400);
    assert.equal((await api("PUT", "/me/cycle/periods/not-a-day", { body: {}, token: kira.accessToken })).status, 400);
  });

  it("removes a start", async () => {
    const start = shiftYmd(today, -40);
    assert.equal((await api("DELETE", `/me/cycle/periods/${start}`, { token: kira.accessToken })).status, 204);
    assert.equal((await api("DELETE", `/me/cycle/periods/${start}`, { token: kira.accessToken })).status, 404);
    assert.equal((await view(kira)).periods.length, 1);
  });

  it("logs a day, replaces it whole, and clears an empty one", async () => {
    const path = `/me/cycle/days/${today}`;
    const first = await api("PUT", path, {
      body: { energy: "high", flow: "none", moods: ["calm"], symptoms: ["bloating", "cramps"] },
      token: kira.accessToken,
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.day.symptoms, ["bloating", "cramps"]);
    const second = await api("PUT", path, { body: { flow: "light" }, token: kira.accessToken });
    assert.deepEqual(second.body.day, { date: today, energy: null, flow: "light", moods: [], symptoms: [] });
    assert.equal((await view(kira)).days.length, 1);
    await api("PUT", path, { body: {}, token: kira.accessToken });
    assert.deepEqual((await view(kira)).days, []);
  });

  it("checks what a day can hold", async () => {
    const path = `/me/cycle/days/${today}`;
    for (const body of [
      { symptoms: ["sneezing"] },
      { moods: ["calm", "calm"] },
      { flow: "gushing" },
      { energy: "medium" },
      { notes: "anything" },
    ]) {
      assert.equal((await api("PUT", path, { body, token: kira.accessToken })).status, 400, JSON.stringify(body));
    }
    const ahead = await api("PUT", `/me/cycle/days/${shiftYmd(today, 4)}`, { body: { flow: "light" }, token: kira.accessToken });
    assert.equal(ahead.status, 400);
  });

  it("keeps each person's cycle to themselves", async () => {
    const theirs = await view(other);
    assert.equal(theirs.settings, null);
    assert.deepEqual(theirs.periods, []);
    const start = (await view(kira)).periods[0].start;
    assert.equal((await api("DELETE", `/me/cycle/periods/${start}`, { token: other.accessToken })).status, 404);
    assert.equal((await view(kira)).periods.length, 1);
  });

  it("moves the cycle over when accounts merge, keeping the survivor's days", async () => {
    const alt = await signIn("kira-alt-cycle@example.com");
    const shared = shiftYmd(today, -1);
    await api("PUT", "/me/cycle/settings", { body: { cycleLength: 33, periodLength: 6 }, token: alt.accessToken });
    await api("PUT", `/me/cycle/periods/${shiftYmd(today, -70)}`, { body: {}, token: alt.accessToken });
    await api("PUT", `/me/cycle/days/${shared}`, { body: { flow: "heavy" }, token: alt.accessToken });
    await api("PUT", `/me/cycle/days/${shared}`, { body: { flow: "spotting" }, token: kira.accessToken });
    await mergeUsers(kira.userId, alt.userId);
    const merged = await view(kira);
    assert.deepEqual(merged.settings, { cycleLength: 29, periodLength: 5 });
    assert.equal(merged.periods.length, 2);
    assert.equal(merged.days.find((day: { date: string }) => day.date === shared).flow, "spotting");
    assert.equal(await prisma.cycleDay.count({ where: { userId: alt.userId } }), 0);
  });

  it("deletes everything when tracking stops", async () => {
    assert.equal((await api("DELETE", "/me/cycle", { token: kira.accessToken })).status, 204);
    const body = await view(kira);
    assert.equal(body.settings, null);
    assert.deepEqual(body.periods, []);
    assert.deepEqual(body.days, []);
  });
});
