import type { NutrientValues } from "../nutrition.ts";
import type { MealView } from "../meals.ts";
import { formatClock } from "../reminder-clock.ts";
import type { NutritionDaysPayload } from "../summary.ts";
import { getZonedParts } from "../timezone.ts";
import type { FrequentFood } from "./frequent-foods.ts";

// What most chat questions need first, in the prompt rather than behind a tool: today's meals,
// this week's days and the foods they log most. Each tool call is another model step (3-6 s), and
// "how was my week?", "what gave me so much salt?" or "what should I snack on?" used to start with
// one. Kept short: one line per meal, numbers rounded.

const MAX_FREQUENT = 8;
const MAX_ITEMS = 30;

function round(value: number | null | undefined): string {
  return value === null || value === undefined ? "?" : String(Math.round(value));
}

function oneDecimal(value: number | null | undefined): string {
  return value === null || value === undefined ? "?" : String(Math.round(value * 10) / 10);
}

function macros(values: NutrientValues): string {
  return `${round(values.energyKcal)} kcal, P${round(values.proteins)} C${round(values.carbohydrates)} F${round(values.fat)} salt ${oneDecimal(values.salt)}g`;
}

export function dayContextText(input: {
  frequent: readonly FrequentFood[];
  meals: readonly MealView[];
  timeZone: string;
  today: string;
  week: NutritionDaysPayload | null;
}): string {
  const parts: string[] = [];
  let items = 0;
  const meals = input.meals.flatMap((meal) => {
    const local = getZonedParts(new Date(meal.eatenAt), input.timeZone);
    const listed = meal.items.slice(0, Math.max(0, MAX_ITEMS - items));
    items += listed.length;
    if (listed.length === 0) return [];
    const foods = listed
      .map((item) => `${item.name}${item.brand ? ` (${item.brand})` : ""} ${round(item.amount)} ${item.unit} [${macros(item.metrics)}, itemId ${item.id}]`)
      .join("; ");
    return [`${meal.label} ${formatClock(local.hour, local.minute)} (mealId ${meal.id}): ${foods}`];
  });
  parts.push(
    meals.length > 0
      ? `Today's meals so far (${input.today}): ${meals.join(" | ")}.`
      : `Nothing is logged today (${input.today}) yet.`,
  );
  const days = (input.week?.days ?? []).filter((day) => day.itemCount > 0);
  if (input.week) {
    parts.push(
      days.length > 0
        ? `This week by day (${input.week.from} to ${input.week.to}): ${days.map((day) => `${day.date} ${macros(day.totals)}`).join("; ")}.`
        : `Nothing logged this week (${input.week.from} to ${input.week.to}).`,
    );
  }
  if (input.frequent.length > 0) {
    parts.push(
      `Foods they log most (60 days): ${input.frequent
        .slice(0, MAX_FREQUENT)
        .map((food) => `${food.name} ${round(food.amount)} ${food.unit} (${food.times}×, ${round(food.kcal)} kcal)`)
        .join("; ")}.`,
    );
  }
  parts.push(
    "Answer from these when they are enough, without calling list_meals, get_nutrition_summary or list_frequent_foods: those are for other days, other nutrients, barcodes or nutriments to log with.",
  );
  return parts.join(" ");
}
