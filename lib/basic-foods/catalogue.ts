import { DAIRY_EGGS } from "./data/dairy-eggs.ts";
import { FRUITS } from "./data/fruits.ts";
import { GRAINS } from "./data/grains.ts";
import { LEGUMES_NUTS } from "./data/legumes-nuts.ts";
import { MEAT } from "./data/meat.ts";
import { PANTRY } from "./data/pantry.ts";
import { POULTRY_FISH } from "./data/poultry-fish.ts";
import { VEGETABLES } from "./data/vegetables.ts";
import type { BasicFamily } from "./types.ts";

// Every basic food, by group. Each group lives in its own file under ./data.
export const BASIC_CATALOGUE: readonly BasicFamily[] = [
  ...FRUITS,
  ...VEGETABLES,
  ...GRAINS,
  ...LEGUMES_NUTS,
  ...DAIRY_EGGS,
  ...MEAT,
  ...POULTRY_FISH,
  ...PANTRY,
];
