import { defineDynamic, defineInstructions, type DynamicContext } from "eve/instructions";
import { clockContextText } from "../../lib/clock-context";
import { liveNutritionContextText } from "../../lib/live-nutrition-context";
import { loadTodayNutritionProgress } from "../../lib/nutrition-progress";
import { prisma } from "../../lib/prisma";
import { dayContextText } from "../../lib/assistant/day-context";
import { frequentFoods } from "../../lib/assistant/frequent-foods";
import { loadNutritionDays, loadTodayNutritionDay } from "../../lib/summary";
import { localWeekDates } from "../../lib/timezone";
import { getLiveUserId } from "../lib/require-user";

// Called before every model call; the same words all through a turn.
export default defineDynamic(async (ctx) =>
  defineInstructions({
    content: await ctx.memo(["clock", ctx.turn?.id ?? null], () => resolveClockContext(ctx)),
  }),
);

async function resolveClockContext(ctx: DynamicContext): Promise<string> {
  const now = new Date();
  let timeZone = "UTC";
  let timezoneIsFallback = true;
  let catalogCountry: string | undefined;
  let userId: string | undefined;
  try {
    userId = await getLiveUserId(ctx);
    if (userId) {
      const profile = await prisma.userProfile.findUnique({
        select: { country: true, timezone: true },
        where: { userId },
      });
      if (profile?.timezone) {
        timeZone = profile.timezone;
        timezoneIsFallback = false;
      }
      catalogCountry = profile?.country ?? undefined;
    }
  } catch {
    return clockContextText({ now, timeZone: "UTC", timezoneIsFallback: true });
  }
  let liveNutrition: string | undefined;
  if (userId) {
    const id = userId;
    const [progress, day] = await Promise.all([
      loadTodayNutritionProgress(id, now)
        .then(liveNutritionContextText)
        .catch(() => undefined),
      loadDayContext(id, now, timeZone).catch((error: unknown) => {
        console.warn("assistant: day context unavailable", error);
        return undefined;
      }),
    ]);
    liveNutrition = [progress, day].filter(Boolean).join(" ") || undefined;
  }
  return clockContextText({ catalogCountry, liveNutrition, now, timeZone, timezoneIsFallback });
}

// Today's meals, this week and their usual foods, so most questions need no look-up step.
async function loadDayContext(userId: string, now: Date, timeZone: string): Promise<string> {
  const week = localWeekDates(now, timeZone);
  const [today, days, frequent] = await Promise.all([
    loadTodayNutritionDay({ now, userId }),
    loadNutritionDays({ from: week.from, now, to: week.to, userId }),
    frequentFoods({ limit: 8, now, userId }),
  ]);
  return dayContextText({ frequent, meals: today.meals, timeZone, today: today.date, week: days });
}
