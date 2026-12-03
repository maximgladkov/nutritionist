import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mergeUsers } from "../identity.ts";
import { prisma } from "../prisma.ts";
import { shiftYmd } from "../timezone.ts";
import { api, closeDatabase, installFakes, resetDatabase, signIn, type Session } from "./test/harness.ts";

let kira: Session;
let other: Session;
let today: string;

async function list(session: Session) {
  const result = await api("GET", "/me/habits", { token: session.accessToken });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}

function start(session: Session, body: Record<string, unknown>) {
  return api("POST", "/me/habits", { body: { frequency: "daily", startedOn: today, ...body }, token: session.accessToken });
}

function answer(session: Session, id: string, date: string, kept: boolean) {
  return api("PUT", `/me/habits/${id}/checkins`, { body: { date, kept }, token: session.accessToken });
}

before(async () => {
  installFakes();
  await resetDatabase();
  kira = await signIn("kira@example.com");
  other = await signIn("other@example.com");
  today = (await list(kira)).today;
});
after(closeDatabase);

describe("habits", () => {
  it("starts with none and the check-in at 21:00", async () => {
    const view = await list(kira);
    assert.deepEqual(view.habits, []);
    assert.deepEqual(view.checkins, []);
    assert.equal(view.checkIn, "21:00");
    assert.match(view.today, /^\d{4}-\d{2}-\d{2}$/);
  });

  it("starts a preset, taking its direction from the preset", async () => {
    const result = await start(kira, { direction: "build", id: "habit-alcohol-1", preset: "alcohol" });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.habit.direction, "quit");
    assert.equal(result.body.habit.name, null);
    assert.equal(result.body.habit.startedOn, today);
    assert.equal(result.body.habit.scheduleFrom, today);
  });

  it("returns the same habit when a start is sent again", async () => {
    const again = await start(kira, { id: "habit-alcohol-1", preset: "alcohol" });
    assert.equal(again.status, 201);
    assert.equal((await list(kira)).habits.length, 1);
  });

  it("starts a custom habit on some days", async () => {
    const result = await start(kira, {
      days: [4, 0, 2],
      description: "Two minutes, end on cold",
      direction: "build",
      emoji: "🚿",
      frequency: "days",
      id: "habit-shower-1",
      name: "Cold shower",
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.deepEqual(result.body.habit.days, [0, 2, 4]);
    assert.equal(result.body.habit.position, 1);
  });

  it("asks for what each schedule needs", async () => {
    assert.equal((await start(kira, { days: [], frequency: "days", id: "habit-bad-0001", preset: "read" })).status, 400);
    assert.equal((await start(kira, { frequency: "weekly", id: "habit-bad-0002", preset: "gym" })).status, 400);
    assert.equal((await start(kira, { id: "habit-bad-0003", name: "No emoji" })).status, 400);
    assert.equal((await start(kira, { id: "habit-bad-0004", preset: "unknown" })).status, 400);
    assert.equal((await start(kira, { days: [1, 1], frequency: "days", id: "habit-bad-0005", preset: "read" })).status, 400);
    const weekly = await start(kira, { frequency: "weekly", id: "habit-gym-0001", perWeek: 3, preset: "gym" });
    assert.equal(weekly.status, 201);
    assert.equal(weekly.body.habit.perWeek, 3);
  });

  it("keeps a far-off start day to today", async () => {
    const result = await start(kira, { id: "habit-water-01", preset: "water", startedOn: "2020-01-01" });
    assert.equal(result.body.habit.startedOn, today);
  });

  it("keeps the start day of a habit made offline and sent days later", async () => {
    const started = shiftYmd(today, -5);
    const result = await start(kira, { id: "habit-offline-1", preset: "read", startedOn: started });
    assert.equal(result.body.habit.startedOn, started);
    assert.equal((await answer(kira, "habit-offline-1", started, true)).status, 200);
    await api("DELETE", "/me/habits/habit-offline-1", { token: kira.accessToken });
  });

  it("stores an answer and changes it when sent again", async () => {
    const first = await answer(kira, "habit-alcohol-1", today, true);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.checkin, { date: today, habitId: "habit-alcohol-1", kept: true });
    await answer(kira, "habit-alcohol-1", today, false);
    const view = await list(kira);
    assert.deepEqual(
      view.checkins.filter((row: any) => row.habitId === "habit-alcohol-1"),
      [{ date: today, habitId: "habit-alcohol-1", kept: false }],
    );
  });

  it("refuses days before the start or still to come", async () => {
    assert.equal((await answer(kira, "habit-alcohol-1", shiftYmd(today, -1), true)).status, 400);
    assert.equal((await answer(kira, "habit-alcohol-1", shiftYmd(today, 2), true)).status, 400);
  });

  it("accepts a late answer for an earlier day", async () => {
    await prisma.habit.update({ data: { startedOn: shiftYmd(today, -10) }, where: { id: "habit-alcohol-1" } });
    const result = await answer(kira, "habit-alcohol-1", shiftYmd(today, -9), true);
    assert.equal(result.status, 200, JSON.stringify(result.body));
  });

  it("moves the schedule start only when the schedule changes", async () => {
    await prisma.habit.update({ data: { scheduleFrom: shiftYmd(today, -5) }, where: { id: "habit-shower-1" } });
    const renamed = await api("PATCH", "/me/habits/habit-shower-1", { body: { name: "Ice shower" }, token: kira.accessToken });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.habit.name, "Ice shower");
    assert.equal(renamed.body.habit.scheduleFrom, shiftYmd(today, -5));
    const same = await api("PATCH", "/me/habits/habit-shower-1", { body: { days: [0, 2, 4], frequency: "days" }, token: kira.accessToken });
    assert.equal(same.body.habit.scheduleFrom, shiftYmd(today, -5));
    const daily = await api("PATCH", "/me/habits/habit-shower-1", { body: { frequency: "daily" }, token: kira.accessToken });
    assert.equal(daily.body.habit.frequency, "daily");
    assert.deepEqual(daily.body.habit.days, []);
    assert.equal(daily.body.habit.scheduleFrom, today);
  });

  it("keeps a preset's name and direction", async () => {
    const result = await api("PATCH", "/me/habits/habit-alcohol-1", {
      body: { direction: "build", name: "Beer" },
      token: kira.accessToken,
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.habit.name, null);
    assert.equal(result.body.habit.direction, "quit");
  });

  it("saves the check-in time", async () => {
    assert.equal((await api("PUT", "/me/habits/check-in", { body: { time: "25:00" }, token: kira.accessToken })).status, 400);
    const result = await api("PUT", "/me/habits/check-in", { body: { time: "20:30" }, token: kira.accessToken });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal((await list(kira)).checkIn, "20:30");
    const me = await api("GET", "/me", { token: kira.accessToken });
    assert.equal(me.body.preferences.habitCheckIn, "20:30");
  });

  it("keeps other people's habits out of reach", async () => {
    assert.deepEqual((await list(other)).habits, []);
    assert.equal((await answer(other, "habit-alcohol-1", today, true)).status, 404);
    assert.equal((await api("PATCH", "/me/habits/habit-alcohol-1", { body: { description: "x" }, token: other.accessToken })).status, 404);
    assert.equal((await api("DELETE", "/me/habits/habit-alcohol-1", { token: other.accessToken })).status, 404);
    assert.equal((await start(other, { id: "habit-alcohol-1", preset: "alcohol" })).status, 400);
  });

  it("stops a habit, keeping its answers", async () => {
    const result = await api("DELETE", "/me/habits/habit-alcohol-1", { token: kira.accessToken });
    assert.equal(result.status, 204);
    const view = await list(kira);
    assert.equal(view.habits.some((habit: any) => habit.id === "habit-alcohol-1"), false);
    assert.equal(view.checkins.some((row: any) => row.habitId === "habit-alcohol-1"), false);
    assert.equal(await prisma.habitCheckin.count({ where: { habitId: "habit-alcohol-1" } }), 2);
    assert.equal((await answer(kira, "habit-alcohol-1", today, true)).status, 404);
    assert.equal((await api("DELETE", "/me/habits/habit-alcohol-1", { token: kira.accessToken })).status, 404);
  });

  it("needs a sign-in", async () => {
    assert.equal((await api("GET", "/me/habits")).status, 401);
  });

  it("moves habits to the surviving account on a merge", async () => {
    const absorbed = await signIn("absorbed@example.com");
    await start(absorbed, { id: "habit-merge-01", preset: "read" });
    await answer(absorbed, "habit-merge-01", today, true);
    await mergeUsers(kira.userId, absorbed.userId);
    const view = await list(kira);
    assert.ok(view.habits.some((habit: any) => habit.id === "habit-merge-01"));
    assert.ok(view.checkins.some((row: any) => row.habitId === "habit-merge-01"));
  });
});
