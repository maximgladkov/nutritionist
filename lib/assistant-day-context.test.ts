import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dayContextText } from "./assistant/day-context.ts";
import type { MealView } from "./meals.ts";
import type { NutrientValues } from "./nutrition.ts";

function values(kcal: number, salt = 0.4): NutrientValues {
  return { carbohydrates: 20, energyKcal: kcal, fat: 3, fiber: 2, proteins: 12.4, salt, saturatedFat: 1, sugars: 5 };
}

const breakfast: MealView = {
  eatenAt: "2026-11-29T07:30:00.000Z",
  id: "meal-1",
  incomplete: [],
  items: [
    {
      amount: 200,
      barcode: null,
      brand: null,
      grams: 200,
      id: "item-1",
      imageUrl: null,
      incomplete: [],
      metrics: values(26, 0.1),
      name: "Cortado",
      nutrimentsPer100g: {},
      serving: null,
      unit: "ml",
    },
  ],
  label: "breakfast",
  totals: values(26, 0.1),
};

describe("dayContextText", () => {
  it("lists today's meals with ids and macros, the week and usual foods, and says when to skip the tools", () => {
    const text = dayContextText({
      frequent: [{ amount: 200, barcode: null, kcal: 26, name: "Cortado", nutrimentsPer100g: {}, proteins: 1.4, times: 12, unit: "ml" }],
      meals: [breakfast],
      timeZone: "Europe/Madrid",
      today: "2026-11-29",
      week: {
        days: [
          { date: "2026-11-23", incomplete: [], itemCount: 0, mealCount: 0, totals: values(0) },
          { date: "2026-11-24", incomplete: [], itemCount: 14, mealCount: 4, totals: values(2340.7, 5.02) },
        ],
        from: "2026-11-23",
        goals: { caloriesPerDay: null, carbsGPerDay: null, fatGPerDay: null, fiberGPerDay: null, proteinGPerDay: null } as never,
        to: "2026-11-29",
        timezone: "Europe/Madrid",
        timezoneIsFallback: false,
        today: "2026-11-29",
      },
    });
    assert.match(text, /Today's meals so far \(2026-11-29\): breakfast 08:30 \(mealId meal-1\): Cortado 200 ml \[26 kcal, P12 C20 F3 salt 0\.1g, itemId item-1\]/);
    assert.match(text, /This week by day \(2026-11-23 to 2026-11-29\): 2026-11-24 2341 kcal/);
    assert.doesNotMatch(text, /2026-11-23 0 kcal/, "empty days are left out");
    assert.match(text, /Foods they log most \(60 days\): Cortado 200 ml \(12×, 26 kcal\)/);
    assert.match(text, /without calling list_meals, get_nutrition_summary or list_frequent_foods/);
    assert.doesNotMatch(text, /\n/, "one line, so it moves to the end of the prompt with the clock");
  });

  it("says when nothing is logged", () => {
    const text = dayContextText({ frequent: [], meals: [], timeZone: "UTC", today: "2026-11-29", week: null });
    assert.match(text, /Nothing is logged today \(2026-11-29\) yet\./);
  });
});
