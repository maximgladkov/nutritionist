// A copy of the app's src/features/habits/schedule.ts: keep the two the same. Which days a habit
// asks about, and what its answers add up to (streaks, the week's count, how often it was kept),
// for the coach to cheer on.

export type HabitDirection = "build" | "quit";
export type HabitFrequency = "daily" | "days" | "weekly";

export type HabitSchedule = {
  days: readonly number[];
  direction: HabitDirection;
  frequency: HabitFrequency;
  id: string;
  perWeek: number | null;
  preset: string | null;
  scheduleFrom: string;
  startedOn: string;
};

export type HabitAnswer = { date: string; habitId: string; kept: boolean };

// How a day looks for one habit:
// kept / missed: answered (missed: a "No", or a planned day left unanswered past the window),
// open: planned and still waiting for an answer, rest: not planned (or a per-week "No"),
// before: before the habit started, future: still to come.
export type DayState = "kept" | "missed" | "open" | "rest" | "before" | "future";

// Days can be answered for today and this many days before; later, unanswered days count as missed.
export const ANSWER_WINDOW_DAYS = 7;

// ---- Dates as YYYY-MM-DD, counted in UTC so daylight saving never skips a day.

function toUtc(ymd: string): number {
  const [year, month, day] = ymd.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

function fromUtc(ms: number): string {
  const date = new Date(ms);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

export function shiftDay(ymd: string, days: number): string {
  return fromUtc(toUtc(ymd) + days * 86_400_000);
}

// 0 = Monday … 6 = Sunday.
export function weekday(ymd: string): number {
  return (new Date(toUtc(ymd)).getUTCDay() + 6) % 7;
}

export function weekStart(ymd: string): string {
  return shiftDay(ymd, -weekday(ymd));
}

export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / 86_400_000);
}

// The phone's today.
export function localToday(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function canAnswer(habit: HabitSchedule, date: string, today: string): boolean {
  return date >= habit.startedOn && date <= today && daysBetween(date, today) <= ANSWER_WINDOW_DAYS;
}

// ---- Yes and no.

// A preset to quit asks about the slip ("Smoked?"), so its yes means not kept. Every other card
// asks whether the habit was kept, so yes means kept.
export function yesMeansKept(habit: Pick<HabitSchedule, "direction" | "preset">): boolean {
  return !(habit.preset !== null && habit.direction === "quit");
}

export function keptFromAnswer(
  habit: Pick<HabitSchedule, "direction" | "preset">,
  yes: boolean
): boolean {
  return yes === yesMeansKept(habit);
}

export function answerFromKept(
  habit: Pick<HabitSchedule, "direction" | "preset">,
  kept: boolean
): boolean {
  return kept === yesMeansKept(habit);
}

// ---- Days.

export type AnswerIndex = ReadonlyMap<string, ReadonlyMap<string, boolean>>;

export function indexAnswers(answers: readonly HabitAnswer[]): AnswerIndex {
  const index = new Map<string, Map<string, boolean>>();
  for (const answer of answers) {
    let days = index.get(answer.habitId);
    if (!days) {
      days = new Map();
      index.set(answer.habitId, days);
    }
    days.set(answer.date, answer.kept);
  }
  return index;
}

// Whether the schedule asks about this day at all (per-week habits are asked every day).
export function isPlanned(habit: HabitSchedule, date: string): boolean {
  if (date < habit.startedOn) return false;
  if (habit.frequency === "days") return habit.days.includes(weekday(date));
  return true;
}

export function dayState(
  habit: HabitSchedule,
  date: string,
  answers: AnswerIndex,
  today: string
): DayState {
  if (date > today) return "future";
  if (date < habit.startedOn) return "before";
  const kept = answers.get(habit.id)?.get(date);
  if (kept === true) return "kept";
  if (habit.frequency === "weekly") {
    // A day without the gym isn't a miss; only the week's count matters. Only today is asked
    // for unprompted.
    if (kept === false) return "rest";
    return date === today ? "open" : "rest";
  }
  if (kept === false) return "missed";
  // A day the old schedule covered, left unanswered, isn't judged by the new one.
  if (date < habit.scheduleFrom) return "rest";
  if (!isPlanned(habit, date)) return "rest";
  return daysBetween(date, today) <= ANSWER_WINDOW_DAYS ? "open" : "missed";
}

// The habits a day's check-in asks about: still open, or per-week ones not answered that day.
export function habitsToAsk<T extends HabitSchedule>(
  habits: readonly T[],
  date: string,
  answers: AnswerIndex,
  today: string
): T[] {
  return habits.filter((habit) => {
    if (!canAnswer(habit, date, today)) return false;
    if (answers.get(habit.id)?.has(date)) return false;
    if (habit.frequency === "weekly") return true;
    return dayState(habit, date, answers, today) === "open";
  });
}

// The habits a day's check-in covers, answered or not (for "Review" and the summary).
export function habitsForDay<T extends HabitSchedule>(
  habits: readonly T[],
  date: string,
  answers: AnswerIndex,
  today: string
): T[] {
  return habits.filter((habit) => {
    if (date < habit.startedOn || date > today) return false;
    if (answers.get(habit.id)?.has(date)) return true;
    return habitsToAsk([habit], date, answers, today).length > 0;
  });
}

// ---- Streaks.

// Planned days kept in a row, back from today. Days still open (today, or recent days not yet
// answered) don't break it; a "No", or a planned day left past the window, does.
function dailyStreak(habit: HabitSchedule, answers: AnswerIndex, today: string): number {
  let streak = 0;
  for (let date = today; date >= habit.startedOn; date = shiftDay(date, -1)) {
    const state = dayState(habit, date, answers, today);
    if (state === "kept") streak += 1;
    else if (state === "missed") break;
  }
  return streak;
}

function dailyBest(habit: HabitSchedule, answers: AnswerIndex, today: string): number {
  let best = 0;
  let run = 0;
  for (let date = habit.startedOn; date <= today; date = shiftDay(date, 1)) {
    const state = dayState(habit, date, answers, today);
    if (state === "kept") {
      run += 1;
      best = Math.max(best, run);
    } else if (state === "missed") {
      run = 0;
    }
  }
  return best;
}

export function keptInWeek(
  habit: HabitSchedule,
  answers: AnswerIndex,
  anyDayOfWeek: string
): number {
  const start = weekStart(anyDayOfWeek);
  const days = answers.get(habit.id);
  let count = 0;
  for (let offset = 0; offset < 7; offset += 1) {
    if (days?.get(shiftDay(start, offset)) === true) count += 1;
  }
  return count;
}

// Weeks in a row that reached the target. This week counts once it's reached and doesn't break
// the run before; the week it started in only counts if it was reached.
function weeklyRuns(
  habit: HabitSchedule,
  answers: AnswerIndex,
  today: string
): { best: number; streak: number } {
  const target = habit.perWeek ?? 1;
  const firstWeek = weekStart(habit.startedOn);
  const thisWeek = weekStart(today);
  const met: boolean[] = [];
  for (let week = firstWeek; week <= thisWeek; week = shiftDay(week, 7)) {
    met.push(keptInWeek(habit, answers, week) >= target);
  }
  let streak = 0;
  for (let i = met.length - 1; i >= 0; i -= 1) {
    if (met[i]) streak += 1;
    else if (i === met.length - 1 || i === 0) continue;
    else break;
  }
  let best = 0;
  let run = 0;
  met.forEach((reached, i) => {
    if (reached) {
      run += 1;
      best = Math.max(best, run);
    } else if (i !== 0 && i !== met.length - 1) {
      run = 0;
    }
  });
  return { best, streak };
}

export type HabitProgress = {
  // Days in a row (weeks in a row for per-week habits).
  streak: number;
  best: number;
  // Per-week habits: kept this week and the target.
  weekDone: number;
  weekTarget: number;
};

export function habitProgress(
  habit: HabitSchedule,
  answers: AnswerIndex,
  today: string
): HabitProgress {
  if (habit.frequency === "weekly") {
    const runs = weeklyRuns(habit, answers, today);
    return { ...runs, weekDone: keptInWeek(habit, answers, today), weekTarget: habit.perWeek ?? 1 };
  }
  return {
    best: dailyBest(habit, answers, today),
    streak: dailyStreak(habit, answers, today),
    weekDone: 0,
    weekTarget: 0,
  };
}

// ---- Analytics over a range of days.

export type RangeSummary = { answered: number; kept: number; missed: number };

export function summarize(
  habit: HabitSchedule,
  answers: AnswerIndex,
  from: string,
  to: string,
  today: string
): RangeSummary {
  const summary: RangeSummary = { answered: 0, kept: 0, missed: 0 };
  const days = answers.get(habit.id);
  const last = to < today ? to : today;
  for (let date = from; date <= last; date = shiftDay(date, 1)) {
    if (days?.has(date)) summary.answered += 1;
    const state = dayState(habit, date, answers, today);
    if (state === "kept") summary.kept += 1;
    else if (state === "missed") summary.missed += 1;
  }
  if (habit.frequency === "weekly") {
    // Kept here means weeks that reached the target, missed the finished weeks that didn't.
    const target = habit.perWeek ?? 1;
    let kept = 0;
    let missed = 0;
    const firstWeek = weekStart(habit.startedOn);
    for (let week = weekStart(from); week <= last; week = shiftDay(week, 7)) {
      if (week < firstWeek) continue;
      const reached = keptInWeek(habit, answers, week) >= target;
      // The week it started in and this week only count once reached.
      const judged = week !== firstWeek && shiftDay(week, 6) < today;
      if (reached) kept += 1;
      else if (judged) missed += 1;
    }
    return { ...summary, kept, missed };
  }
  return summary;
}

// Kept out of everything judged, 0..1, or null when nothing was.
export function keptShare(summary: RangeSummary): number | null {
  const judged = summary.kept + summary.missed;
  return judged === 0 ? null : summary.kept / judged;
}

// Earlier days in the window that still have something to answer, newest first.
export function daysToAnswer(
  habits: readonly HabitSchedule[],
  answers: AnswerIndex,
  today: string
): string[] {
  const days: string[] = [];
  for (let back = 1; back <= ANSWER_WINDOW_DAYS; back += 1) {
    const date = shiftDay(today, -back);
    const open = habitsToAsk(habits, date, answers, today).filter(
      (habit) => habit.frequency !== "weekly"
    );
    if (open.length > 0) days.push(date);
  }
  return days;
}
