// Ordering a meal's foods by how much of each there is (shared meal page and preview image).

// How much a food weighs, in grams: grams as they are, millilitres as grams, servings by the
// serving's weight. Null when it can't be told (a serving with no weight).
export function foodWeightGrams(food: {
  readonly amount: number;
  readonly serving?: { readonly grams: number } | null;
  readonly unit: "g" | "ml" | "serving";
}): number | null {
  if (food.unit === "serving") {
    return food.serving?.grams ? food.amount * food.serving.grams : null;
  }
  return food.amount;
}

// Heaviest first; foods of unknown weight go last, and ties keep the order they were logged in.
export function byWeight<T extends Parameters<typeof foodWeightGrams>[0]>(foods: readonly T[]): T[] {
  return foods
    .map((food, index) => ({ food, index, weight: foodWeightGrams(food) }))
    .sort((a, b) => {
      if (a.weight === null || b.weight === null) {
        return a.weight === b.weight ? a.index - b.index : a.weight === null ? 1 : -1;
      }
      return b.weight - a.weight || a.index - b.index;
    })
    .map(({ food }) => food);
}
