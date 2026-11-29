import { apiDeps } from "./api/deps.ts";
import { OuraError, type OuraDailyActivity, type OuraSleep } from "./oura.ts";
import { prisma } from "./prisma.ts";
import { openSecret, sealSecret } from "./secret-box.ts";
import { readSummaryContext } from "./summary.ts";
import { shiftYmd } from "./timezone.ts";

// Brings a user's Oura days into OuraDay, and their steps and active calories into DailyActivity.
// Runs when the app opens, after sign-in, and when an Oura webhook says something changed.

// Days fetched on the first sync, and on later ones (Oura revises the last day or two).
export const OURA_FIRST_SYNC_DAYS = 30;
export const OURA_SYNC_DAYS = 7;
// A sync that started longer ago than this has died (a timed-out function), so another may run.
const STALE_SYNC_MS = 2 * 60_000;
// Refresh a little before the access token runs out.
const REFRESH_EARLY_MS = 5 * 60_000;

export type OuraSyncResult = "synced" | "busy" | "expired" | "forbidden" | "not_connected" | "failed";

type Connection = NonNullable<Awaited<ReturnType<typeof prisma.ouraConnection.findUnique>>>;

function expiresAt(expiresIn: number): Date {
  return new Date(apiDeps().now().getTime() + expiresIn * 1000);
}

async function markExpired(userId: string): Promise<void> {
  await prisma.ouraConnection.updateMany({ data: { status: "expired", syncError: null }, where: { userId } });
}

// A fresh access token, refreshing it when it is about to run out. The new pair is stored before
// it is used, since the old refresh token is spent. null: Oura no longer accepts this connection.
async function accessToken(row: Connection, force = false): Promise<string | null> {
  if (!row.accessToken || !row.refreshToken) {
    return null;
  }
  const now = apiDeps().now().getTime();
  if (!force && row.accessExpiresAt && row.accessExpiresAt.getTime() - REFRESH_EARLY_MS > now) {
    return openSecret(row.accessToken);
  }
  try {
    const tokens = await apiDeps().oura.refresh(openSecret(row.refreshToken));
    const sealed = {
      accessExpiresAt: expiresAt(tokens.expiresIn),
      accessToken: sealSecret(tokens.accessToken),
      refreshToken: sealSecret(tokens.refreshToken),
    };
    // Only replaces the pair that was spent, in case another refresh got there first.
    const saved = await prisma.ouraConnection.updateMany({
      data: sealed,
      where: { refreshToken: row.refreshToken, userId: row.userId },
    });
    if (saved.count === 0) {
      const latest = await prisma.ouraConnection.findUnique({ where: { userId: row.userId } });
      return latest?.accessToken && latest.status === "connected" ? openSecret(latest.accessToken) : null;
    }
    return tokens.accessToken;
  } catch (error) {
    // invalid_grant: the refresh token was spent or revoked. Anything else (a wrong client
    // secret, Oura being down) fails this sync without giving up on the link.
    if (error instanceof OuraError && error.code === "invalid_grant") {
      // The token may have been refreshed by another sync in the meantime.
      const latest = await prisma.ouraConnection.findUnique({ where: { userId: row.userId } });
      if (latest?.accessToken && latest.refreshToken !== row.refreshToken && latest.status === "connected") {
        return openSecret(latest.accessToken);
      }
      return null;
    }
    throw error;
  }
}

export type OuraDayValues = {
  activeKcal: number | null;
  activityScore: number | null;
  readinessScore: number | null;
  sleepScore: number | null;
  sleepSeconds: number | null;
  steps: number | null;
  totalKcal: number | null;
};

const EMPTY_DAY: OuraDayValues = {
  activeKcal: null,
  activityScore: null,
  readinessScore: null,
  sleepScore: null,
  sleepSeconds: null,
  steps: null,
  totalKcal: null,
};

const intOrNull = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null);

// Time asleep for each day: the night's main sleep ("long_sleep"), or the day's naps when there
// was no main sleep. Deleted and rejected sleeps don't count.
export function sleepSecondsByDay(periods: readonly OuraSleep[]): Map<string, number> {
  const main = new Map<string, number>();
  const naps = new Map<string, number>();
  for (const period of periods) {
    const seconds = period.total_sleep_duration ?? 0;
    if (seconds <= 0) continue;
    const target = period.type === "long_sleep" ? main : period.type === "sleep" || period.type === "late_nap" ? naps : null;
    target?.set(period.day, (target.get(period.day) ?? 0) + seconds);
  }
  for (const [day, seconds] of naps) {
    if (!main.has(day)) main.set(day, seconds);
  }
  return main;
}

// The ring was worn that day: it counted steps or burned calories. A day it wasn't worn comes
// back as zeros, and those shouldn't replace what the phone counted.
export function ouraHasActivity(activity: Pick<OuraDailyActivity, "active_calories" | "steps">): boolean {
  return (activity.steps ?? 0) > 0 || (activity.active_calories ?? 0) > 0;
}

async function fetchDays(token: string, from: string, today: string): Promise<Map<string, OuraDayValues>> {
  const client = apiDeps().oura;
  // One day either side, since the docs don't say whether the end of the range is included.
  const range = { endDate: shiftYmd(today, 1), startDate: shiftYmd(from, -1) };
  const [activity, sleepDays, readiness, sleeps] = await Promise.all([
    client.list(token, "daily_activity", range),
    client.list(token, "daily_sleep", range),
    client.list(token, "daily_readiness", range),
    client.list(token, "sleep", range),
  ]);
  const days = new Map<string, OuraDayValues>();
  const day = (date: string): OuraDayValues | null => {
    if (date < from || date > today) return null;
    const found = days.get(date) ?? { ...EMPTY_DAY };
    days.set(date, found);
    return found;
  };
  for (const doc of activity) {
    const target = day(doc.day);
    if (!target) continue;
    if (ouraHasActivity(doc)) {
      target.steps = intOrNull(doc.steps);
      target.activeKcal = intOrNull(doc.active_calories);
    }
    target.totalKcal = intOrNull(doc.total_calories) || null;
    target.activityScore = intOrNull(doc.score);
  }
  for (const doc of sleepDays) {
    const target = day(doc.day);
    if (target) target.sleepScore = intOrNull(doc.score);
  }
  for (const doc of readiness) {
    const target = day(doc.day);
    if (target) target.readinessScore = intOrNull(doc.score);
  }
  for (const [date, seconds] of sleepSecondsByDay(sleeps)) {
    const target = day(date);
    if (target) target.sleepSeconds = seconds;
  }
  return days;
}

async function saveDays(userId: string, days: Map<string, OuraDayValues>): Promise<void> {
  await prisma.$transaction(
    [...days].flatMap(([date, values]) => {
      const writes = [
        prisma.ouraDay.upsert({
          create: { date, userId, ...values },
          update: values,
          where: { userId_date: { date, userId } },
        }),
      ];
      // Oura's steps and burn take the place of the phone's for days the ring was worn.
      if (values.steps !== null || values.activeKcal !== null) {
        const activity = { activeKcal: values.activeKcal, steps: values.steps };
        writes.push(
          prisma.dailyActivity.upsert({
            create: { date, userId, ...activity },
            update: activity,
            where: { userId_date: { date, userId } },
          }) as never,
        );
      }
      return writes;
    }),
  );
}

// Oura's steps and active calories for these days, where the ring has them. Apple Health's sync
// uses this so it doesn't overwrite the ring's numbers.
export async function ouraActivityFor(userId: string, dates: readonly string[]): Promise<Map<string, { activeKcal: number | null; steps: number | null }>> {
  if (dates.length === 0) {
    return new Map();
  }
  const rows = await prisma.ouraDay.findMany({
    select: { activeKcal: true, date: true, steps: true },
    where: { date: { in: [...dates] }, OR: [{ steps: { not: null } }, { activeKcal: { not: null } }], userId },
  });
  return new Map(rows.map((row) => [row.date, { activeKcal: row.activeKcal, steps: row.steps }]));
}

// Syncs the last `days` days. Only one sync runs per user at a time; a second one returns "busy".
export async function syncOura(userId: string, options: { days?: number } = {}): Promise<OuraSyncResult> {
  const now = apiDeps().now();
  const claimed = await prisma.ouraConnection.updateMany({
    data: { syncStartedAt: now },
    where: {
      OR: [{ syncStartedAt: null }, { syncStartedAt: { lt: new Date(now.getTime() - STALE_SYNC_MS) } }],
      status: "connected",
      userId,
    },
  });
  if (claimed.count === 0) {
    const row = await prisma.ouraConnection.findUnique({ select: { status: true }, where: { userId } });
    return row?.status === "connected" ? "busy" : row?.status === "expired" ? "expired" : "not_connected";
  }
  try {
    const row = await prisma.ouraConnection.findUnique({ where: { userId } });
    if (!row) return "not_connected";
    const { today } = await readSummaryContext(userId, now);
    const days = options.days ?? (row.lastSyncedAt ? OURA_SYNC_DAYS : OURA_FIRST_SYNC_DAYS);
    const from = shiftYmd(today, -(days - 1));
    let token = await accessToken(row);
    if (!token) {
      await markExpired(userId);
      return "expired";
    }
    let fetched: Map<string, OuraDayValues>;
    try {
      fetched = await fetchDays(token, from, today);
    } catch (error) {
      if (!(error instanceof OuraError) || error.status !== 401) throw error;
      // Oura turned down a token it gave out: refresh once and try again.
      const latest = await prisma.ouraConnection.findUnique({ where: { userId } });
      token = latest ? await accessToken(latest, true) : null;
      if (!token) {
        await markExpired(userId);
        return "expired";
      }
      fetched = await fetchDays(token, from, today);
    }
    await saveDays(userId, fetched);
    await prisma.ouraConnection.update({ data: { lastSyncedAt: apiDeps().now(), syncError: null }, where: { userId } });
    return "synced";
  } catch (error) {
    // 403: the Oura membership ran out, or the user didn't share daily data. The link still works.
    if (error instanceof OuraError && error.status === 403) {
      await prisma.ouraConnection.updateMany({ data: { syncError: "forbidden" }, where: { userId } });
      return "forbidden";
    }
    console.error("oura: sync failed", error);
    await prisma.ouraConnection.updateMany({ data: { syncError: "failed" }, where: { userId } });
    return "failed";
  } finally {
    await prisma.ouraConnection
      .updateMany({ data: { syncStartedAt: null }, where: { userId } })
      .catch((error: unknown) => console.warn("oura: couldn't release the sync", error));
  }
}
