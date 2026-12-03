import { z } from "zod";
import type { Prisma } from "../../../generated/prisma/client.ts";
import { prisma } from "../../prisma.ts";
import { readSummaryContext } from "../../summary.ts";
import { shiftYmd } from "../../timezone.ts";
import { invalid, notFound } from "../errors.ts";
import { readJson } from "../http.ts";
import type { RouteDefinition } from "../router.ts";
import { ymdSchema } from "../schemas.ts";
import { readPreferences } from "./me.ts";

// Habits and their daily answers. Streaks and analytics are worked out in the app from the
// answers, so they stay right while changes wait offline; the server stores and checks.

// The app's presets, each one to build or to quit. The name, question and picture live in the app.
export const HABIT_PRESETS = {
  alcohol: "quit",
  breathe: "build",
  fastfood: "quit",
  gym: "build",
  latesnack: "quit",
  read: "build",
  screen: "quit",
  sleep: "build",
  smoking: "quit",
  sweets: "quit",
  veg: "build",
  walk: "build",
  water: "build",
} as const;

export const DEFAULT_CHECK_IN = "21:00";
const MAX_ACTIVE_HABITS = 30;
// How long the app keeps queued changes (its mutation cache age).
const OFFLINE_DAYS = 14;

const presetSchema = z.enum(Object.keys(HABIT_PRESETS) as [keyof typeof HABIT_PRESETS, ...(keyof typeof HABIT_PRESETS)[]]);
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Use a habit id from the app.");
const daysSchema = z
  .array(z.number().int().min(0).max(6))
  .max(7)
  .refine((days) => new Set(days).size === days.length, "List each day once.");

const scheduleFields = {
  days: daysSchema.optional(),
  frequency: z.enum(["daily", "days", "weekly"]),
  perWeek: z.number().int().min(1).max(7).nullable().optional(),
};

const customFields = {
  description: z.string().trim().max(120).nullable().optional(),
  emoji: z.string().trim().min(1).max(16).optional(),
  name: z.string().trim().min(1, "Give the habit a name.").max(60).optional(),
};

const createSchema = z
  .object({
    ...scheduleFields,
    ...customFields,
    direction: z.enum(["build", "quit"]).optional(),
    id: idSchema,
    preset: presetSchema.nullable().optional(),
    // The person's local day when it was started (sent by the app, so a habit made offline
    // starts on the right day).
    startedOn: ymdSchema.optional(),
  })
  .strict();

const updateSchema = z
  .object({
    ...customFields,
    days: daysSchema.optional(),
    direction: z.enum(["build", "quit"]).optional(),
    frequency: scheduleFields.frequency.optional(),
    perWeek: scheduleFields.perWeek,
  })
  .strict();

const checkinSchema = z.object({ date: ymdSchema, kept: z.boolean() }).strict();
const checkInTimeSchema = z
  .object({ time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a HH:MM time.") })
  .strict();

type Schedule = { days: number[]; frequency: "daily" | "days" | "weekly"; perWeek: number | null };

// Days for "some days", a target for "per week", nothing extra for "every day".
function checkSchedule(input: { days?: number[]; frequency: Schedule["frequency"]; perWeek?: number | null }): Schedule {
  if (input.frequency === "days") {
    if (!input.days || input.days.length === 0) throw invalid("Pick at least one day.");
    return { days: [...input.days].sort((a, b) => a - b), frequency: "days", perWeek: null };
  }
  if (input.frequency === "weekly") {
    if (!input.perWeek) throw invalid("Say how many times a week.");
    return { days: [], frequency: "weekly", perWeek: input.perWeek };
  }
  return { days: [], frequency: "daily", perWeek: null };
}

type HabitRow = Prisma.HabitGetPayload<object>;

function habitView(row: HabitRow) {
  return {
    days: row.days,
    description: row.description,
    direction: row.direction,
    emoji: row.emoji,
    frequency: row.frequency,
    id: row.id,
    name: row.name,
    perWeek: row.perWeek,
    position: row.position,
    preset: row.preset,
    scheduleFrom: row.scheduleFrom,
    startedOn: row.startedOn,
  };
}

async function todayFor(userId: string): Promise<string> {
  return (await readSummaryContext(userId)).today;
}

async function ownedHabit(userId: string, id: string): Promise<HabitRow> {
  const habit = await prisma.habit.findFirst({ where: { id, stoppedAt: null, userId } });
  if (!habit) throw notFound("Habit not found.");
  return habit;
}

export async function habitsView(userId: string) {
  const [habits, profile, today] = await Promise.all([
    prisma.habit.findMany({ orderBy: [{ position: "asc" }, { createdAt: "asc" }], where: { stoppedAt: null, userId } }),
    prisma.userProfile.findUnique({ select: { preferences: true }, where: { userId } }),
    todayFor(userId),
  ]);
  const checkins = await prisma.habitCheckin.findMany({
    orderBy: { date: "asc" },
    select: { date: true, habitId: true, kept: true },
    where: { habitId: { in: habits.map((habit) => habit.id) }, userId },
  });
  return {
    checkIn: readPreferences(profile?.preferences).habitCheckIn ?? DEFAULT_CHECK_IN,
    checkins,
    habits: habits.map(habitView),
    today,
  };
}

export const habitRoutes: RouteDefinition[] = [
  { handler: async ({ user }) => habitsView(user.id), method: "GET", path: "/me/habits" },
  {
    async handler({ request, user }) {
      const body = await readJson(request, checkInTimeSchema);
      const current = await prisma.userProfile.findUnique({ select: { preferences: true }, where: { userId: user.id } });
      const preferences = { ...readPreferences(current?.preferences), habitCheckIn: body.time };
      await prisma.userProfile.upsert({
        create: { preferences, userId: user.id },
        update: { preferences },
        where: { userId: user.id },
      });
      return { checkIn: body.time };
    },
    method: "PUT",
    path: "/me/habits/check-in",
  },
  {
    // Starting a habit. The id is the app's, so sending the same habit again (a retry after a
    // lost connection) returns it instead of making a second one.
    async handler({ request, user }) {
      const body = await readJson(request, createSchema);
      const existing = await prisma.habit.findUnique({ where: { id: body.id } });
      if (existing) {
        if (existing.userId !== user.id) throw invalid("Use a new habit id.");
        return { habit: habitView(existing) };
      }
      const schedule = checkSchedule(body);
      const preset = body.preset ?? null;
      if (!preset && (!body.name || !body.emoji)) throw invalid("Give the habit a name and an emoji.");
      const direction = preset ? HABIT_PRESETS[preset] : (body.direction ?? "build");
      const today = await todayFor(user.id);
      // The phone's day it was started: up to two weeks back, for a habit made offline and sent
      // late (answers for those days follow it), or a day ahead for a phone a time zone away.
      const startedOn =
        body.startedOn && body.startedOn >= shiftYmd(today, -OFFLINE_DAYS) && body.startedOn <= shiftYmd(today, 1)
          ? body.startedOn
          : today;
      const active = await prisma.habit.count({ where: { stoppedAt: null, userId: user.id } });
      if (active >= MAX_ACTIVE_HABITS) throw invalid(`Track up to ${MAX_ACTIVE_HABITS} habits at a time.`);
      const last = await prisma.habit.aggregate({ _max: { position: true }, where: { userId: user.id } });
      const habit = await prisma.habit.create({
        data: {
          ...schedule,
          description: body.description || null,
          direction,
          emoji: preset ? null : body.emoji,
          id: body.id,
          name: preset ? null : body.name,
          position: (last._max.position ?? -1) + 1,
          preset,
          scheduleFrom: startedOn,
          startedOn,
          userId: user.id,
        },
      });
      return { habit: habitView(habit) };
    },
    method: "POST",
    path: "/me/habits",
  },
  {
    async handler({ params, request, user }) {
      const body = await readJson(request, updateSchema);
      const habit = await ownedHabit(user.id, params.id);
      const data: Prisma.HabitUpdateInput = {};
      if (!habit.preset) {
        if (body.name !== undefined) data.name = body.name;
        if (body.emoji !== undefined) data.emoji = body.emoji;
        if (body.direction !== undefined) data.direction = body.direction;
      }
      if (body.description !== undefined) data.description = body.description || null;
      if (body.frequency !== undefined || body.days !== undefined || body.perWeek !== undefined) {
        const schedule = checkSchedule({
          days: body.days ?? habit.days,
          frequency: body.frequency ?? habit.frequency,
          perWeek: body.perWeek === undefined ? habit.perWeek : body.perWeek,
        });
        const changed =
          schedule.frequency !== habit.frequency ||
          schedule.perWeek !== habit.perWeek ||
          schedule.days.join() !== habit.days.join();
        if (changed) {
          Object.assign(data, schedule);
          // Days before today left unanswered aren't judged by the new schedule.
          data.scheduleFrom = await todayFor(user.id);
        }
      }
      const updated = await prisma.habit.update({ data, where: { id: habit.id } });
      return { habit: habitView(updated) };
    },
    method: "PATCH",
    path: "/me/habits/:id",
  },
  {
    // Stopping a habit: it leaves the lists, its answers are kept.
    async handler({ params, user }) {
      const habit = await ownedHabit(user.id, params.id);
      await prisma.habit.update({ data: { stoppedAt: new Date() }, where: { id: habit.id } });
      return null;
    },
    method: "DELETE",
    path: "/me/habits/:id",
  },
  {
    // One day's answer, sent again to change it. How far back a day can be answered is the
    // app's rule; answers can arrive late from a phone that was offline.
    async handler({ params, request, user }) {
      const body = await readJson(request, checkinSchema);
      const habit = await ownedHabit(user.id, params.id);
      if (body.date < habit.startedOn) throw invalid("That day is before the habit started.");
      if (body.date > shiftYmd(await todayFor(user.id), 1)) throw invalid("That day hasn't come yet.");
      const checkin = await prisma.habitCheckin.upsert({
        create: { date: body.date, habitId: habit.id, kept: body.kept, userId: user.id },
        select: { date: true, habitId: true, kept: true },
        update: { kept: body.kept },
        where: { habitId_date: { date: body.date, habitId: habit.id } },
      });
      return { checkin };
    },
    method: "PUT",
    path: "/me/habits/:id/checkins",
  },
];
