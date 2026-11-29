import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { byWeight, foodWeightGrams } from "./food-weight.ts";

describe("shared meal food order", () => {
  it("weighs grams, millilitres and servings in grams", () => {
    assert.equal(foodWeightGrams({ amount: 75, unit: "g" }), 75);
    assert.equal(foodWeightGrams({ amount: 250, unit: "ml" }), 250);
    assert.equal(foodWeightGrams({ amount: 2, serving: { grams: 30 }, unit: "serving" }), 60);
    assert.equal(foodWeightGrams({ amount: 1, serving: null, unit: "serving" }), null);
  });

  it("puts the heaviest first and unknown weights last, keeping ties in logged order", () => {
    const foods = [
      { amount: 1, name: "stew", serving: null, unit: "serving" as const },
      { amount: 75, name: "bread", unit: "g" as const },
      { amount: 108, name: "chicken", unit: "g" as const },
      { amount: 75, name: "jam", unit: "g" as const },
      { amount: 2, name: "slices", serving: { grams: 40 }, unit: "serving" as const },
      { amount: 200, name: "milk", unit: "ml" as const },
    ];
    assert.deepEqual(
      byWeight(foods).map((food) => food.name),
      ["milk", "chicken", "slices", "bread", "jam", "stew"],
    );
  });
});
