import { z } from "zod";
import { prisma } from "../../prisma.ts";
import { readSummaryContext } from "../../summary.ts";
import { shiftYmd } from "../../timezone.ts";
import { invalid, notFound } from "../errors.ts";
import { readJson } from "../http.ts";
import type { RouteDefinition } from "../router.ts";
import { ymdSchema } from "../schemas.ts";

// Cycle tracking. Private to the person: these routes are the only place the data is read, so it
// never reaches coaches, groups or the assistant. Where they are in the cycle, the next period and
// the fertile window are worked out in the app from the period starts, so they stay right while
// changes wait offline; the server stores and checks.

export const CYCLE_SYMPTOMS = [
  "cramps",
  "bloating",
  "headache",
  "tender_breasts",
  "acne",
  "back_pain",
  "tired",
  "cravings",
  "trouble_sleeping",
] as const;
export const CYCLE_MOODS = ["calm", "happy", "irritable", "anxious", "low"] as const;

const MIN_CYCLE = 20;
const MAX_CYCLE = 45;
const MIN_PERIOD = 2;
const MAX_PERIOD = 10;
// How far back a period start can be set (a Health import brings a few years).
const HISTORY_DAYS = 3 * 366;

function unique<T>(values: T[]): boolean {
  return new Set(values).size === values.length;
}

const settingsSchema = z
  .object({
    cycleLength: z.number().int().min(MIN_CYCLE).max(MAX_CYCLE),
    periodLength: z.number().int().min(MIN_PERIOD).max(MAX_PERIOD),
  })
  .strict();

const periodSchema = z.object({ source: z.enum(["app", "health"]).optional() }).strict();

// Several starts at once, for set-up's last period and a Health import.
const periodsSchema = z
  .object({
    source: z.enum(["app", "health"]).optional(),
    starts: z.array(ymdSchema).min(1).max(200).refine(unique, "List each day once."),
  })
  .strict();

const daySchema = z
  .object({
    energy: z.enum(["low", "normal", "high"]).nullable().optional(),
    flow: z.enum(["none", "spotting", "light", "medium", "heavy"]).nullable().optional(),
    moods: z.array(z.enum(CYCLE_MOODS)).max(CYCLE_MOODS.length).refine(unique, "List each mood once.").optional(),
    symptoms: z
      .array(z.enum(CYCLE_SYMPTOMS))
      .max(CYCLE_SYMPTOMS.length)
      .refine(unique, "List each symptom once.")
      .optional(),
  })
  .strict();

async function todayFor(userId: string): Promise<string> {
  return (await readSummaryContext(userId)).today;
}

// A day that has come (a phone a time zone ahead may be a day on) and isn't too long ago.
async function checkDay(userId: string, date: string): Promise<void> {
  const today = await todayFor(userId);
  if (date > shiftYmd(today, 1)) throw invalid("That day hasn't come yet.");
  if (date < shiftYmd(today, -HISTORY_DAYS)) throw invalid("That day is too long ago.");
}

function parseDate(value: string | undefined): string {
  const parsed = ymdSchema.safeParse(value);
  if (!parsed.success) throw invalid("Use a YYYY-MM-DD date.");
  return parsed.data;
}

export async function cycleView(userId: string) {
  const [settings, periods, days, today] = await Promise.all([
    prisma.cycleSettings.findUnique({ where: { userId } }),
    prisma.cyclePeriod.findMany({ orderBy: { start: "asc" }, select: { source: true, start: true }, where: { userId } }),
    prisma.cycleDay.findMany({
      orderBy: { date: "asc" },
      select: { date: true, energy: true, flow: true, moods: true, symptoms: true },
      where: { userId },
    }),
    todayFor(userId),
  ]);
  return {
    days,
    periods,
    settings: settings ? { cycleLength: settings.cycleLength, periodLength: settings.periodLength } : null,
    today,
  };
}

export const cycleRoutes: RouteDefinition[] = [
  { handler: async ({ user }) => cycleView(user.id), method: "GET", path: "/me/cycle" },
  {
    // Set-up, and changing the usual lengths later.
    async handler({ request, user }) {
      const body = await readJson(request, settingsSchema);
      const settings = await prisma.cycleSettings.upsert({
        create: { ...body, userId: user.id },
        update: body,
        where: { userId: user.id },
      });
      return { settings: { cycleLength: settings.cycleLength, periodLength: settings.periodLength } };
    },
    method: "PUT",
    path: "/me/cycle/settings",
  },
  {
    // Starts added together; one that's already there is left as it is.
    async handler({ request, user }) {
      const body = await readJson(request, periodsSchema);
      const today = await todayFor(user.id);
      for (const start of body.starts) {
        if (start > shiftYmd(today, 1)) throw invalid("That day hasn't come yet.");
      }
      const oldest = shiftYmd(today, -HISTORY_DAYS);
      await prisma.cyclePeriod.createMany({
        data: body.starts
          .filter((start) => start >= oldest)
          .map((start) => ({ source: body.source ?? "app", start, userId: user.id })),
        skipDuplicates: true,
      });
      return cycleView(user.id);
    },
    method: "POST",
    path: "/me/cycle/periods",
  },
  {
    // "Period started" on a day; sending it again changes nothing.
    async handler({ params, request, user }) {
      const start = parseDate(params.start);
      const body = await readJson(request, periodSchema);
      await checkDay(user.id, start);
      const period = await prisma.cyclePeriod.upsert({
        create: { source: body.source ?? "app", start, userId: user.id },
        select: { source: true, start: true },
        update: {},
        where: { userId_start: { start, userId: user.id } },
      });
      return { period };
    },
    method: "PUT",
    path: "/me/cycle/periods/:start",
  },
  {
    async handler({ params, user }) {
      const start = parseDate(params.start);
      const removed = await prisma.cyclePeriod.deleteMany({ where: { start, userId: user.id } });
      if (removed.count === 0) throw notFound("Period not found.");
      return null;
    },
    method: "DELETE",
    path: "/me/cycle/periods/:start",
  },
  {
    // One day's log, sent whole each time (what's left out is cleared).
    async handler({ params, request, user }) {
      const date = parseDate(params.date);
      const body = await readJson(request, daySchema);
      await checkDay(user.id, date);
      const data = {
        energy: body.energy ?? null,
        flow: body.flow ?? null,
        moods: body.moods ?? [],
        symptoms: body.symptoms ?? [],
      };
      const empty = !data.energy && !data.flow && data.moods.length === 0 && data.symptoms.length === 0;
      if (empty) {
        await prisma.cycleDay.deleteMany({ where: { date, userId: user.id } });
        return { day: { date, ...data } };
      }
      const day = await prisma.cycleDay.upsert({
        create: { ...data, date, userId: user.id },
        select: { date: true, energy: true, flow: true, moods: true, symptoms: true },
        update: data,
        where: { userId_date: { date, userId: user.id } },
      });
      return { day };
    },
    method: "PUT",
    path: "/me/cycle/days/:date",
  },
  {
    // Stopping: everything is deleted, not kept aside.
    async handler({ user }) {
      await prisma.$transaction([
        prisma.cycleDay.deleteMany({ where: { userId: user.id } }),
        prisma.cyclePeriod.deleteMany({ where: { userId: user.id } }),
        prisma.cycleSettings.deleteMany({ where: { userId: user.id } }),
      ]);
      return null;
    },
    method: "DELETE",
    path: "/me/cycle",
  },
];
