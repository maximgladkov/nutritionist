import { prisma } from "../prisma.ts";
import { habitProgress, habitsToAsk, indexAnswers, shiftDay, type HabitSchedule } from "../habit-schedule.ts";

// Habits for the coach: what's worth a word of cheer (a run kept up, a weekly goal reached) and
// what's still waiting to be answered. Preset names are the app's, in English for the model.

const PRESET_NAMES: Record<string, string> = {
  alcohol: "being alcohol-free",
  breathe: "breathing slowly for 5 minutes",
  fastfood: "no fast food",
  gym: "going to the gym",
  latesnack: "no late snacks",
  read: "reading 20 minutes",
  screen: "less screen time",
  sleep: "sleeping 8 hours",
  smoking: "not smoking",
  sweets: "no sweets",
  veg: "eating vegetables",
  walk: "walking 8,000 steps",
  water: "drinking 2 litres of water",
};

// Runs worth celebrating on their own, besides a new best.
const MILESTONES = new Set([3, 5, 7, 10, 14, 21, 30, 45, 60, 75, 90, 100, 150, 200, 250, 300, 365]);

export type HabitFacts = {
  // Today's answers, so a check-in makes the coach look again.
  answeredToday: number;
  // The longest run going on, a weekly goal reached this week, and what's still open.
  best: { days: number; name: string; record: boolean; milestone: boolean } | null;
  week: { done: number; name: string; target: number } | null;
  openToday: number;
  openYesterday: number;
};

export function habitLabel(habit: { name: string | null; preset: string | null }): string {
  return habit.preset ? (PRESET_NAMES[habit.preset] ?? habit.preset) : `“${habit.name ?? ""}”`;
}

export async function loadHabitFacts(userId: string, today: string): Promise<HabitFacts | null> {
  const habits = await prisma.habit.findMany({ where: { stoppedAt: null, userId } });
  if (habits.length === 0) return null;
  const rows = await prisma.habitCheckin.findMany({
    select: { date: true, habitId: true, kept: true },
    where: { habitId: { in: habits.map((habit) => habit.id) }, userId },
  });
  const answers = indexAnswers(rows);
  const schedules: (HabitSchedule & { name: string | null })[] = habits.map((habit) => ({
    days: habit.days,
    direction: habit.direction,
    frequency: habit.frequency,
    id: habit.id,
    name: habit.name,
    perWeek: habit.perWeek,
    preset: habit.preset,
    scheduleFrom: habit.scheduleFrom,
    startedOn: habit.startedOn,
  }));

  let best: HabitFacts["best"] = null;
  let week: HabitFacts["week"] = null;
  for (const habit of schedules) {
    const progress = habitProgress(habit, answers, today);
    if (habit.frequency === "weekly") {
      if (progress.weekDone >= progress.weekTarget && progress.weekTarget > 0 && !week) {
        week = { done: progress.weekDone, name: habitLabel(habit), target: progress.weekTarget };
      }
      continue;
    }
    if (progress.streak >= 3 && (!best || progress.streak > best.days)) {
      best = {
        days: progress.streak,
        milestone: MILESTONES.has(progress.streak),
        name: habitLabel(habit),
        record: progress.streak >= progress.best && progress.streak >= 5,
      };
    }
  }
  const yesterday = shiftDay(today, -1);
  return {
    answeredToday: rows.filter((row) => row.date === today).length,
    best,
    openToday: habitsToAsk(schedules, today, answers, today).length,
    openYesterday: habitsToAsk(schedules, yesterday, answers, today).filter((habit) => habit.frequency !== "weekly").length,
    week,
  };
}
