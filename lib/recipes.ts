import type { Prisma } from "../generated/prisma/client.ts";
import { previewMealItems, upsertMealItems, type MealItemInput, type MealView } from "./meals.ts";
import { computeItemNutrition, NUTRIENT_KEYS, sumNutrients, type AmountUnit, type NutrientValues } from "./nutrition.ts";
import type { ProductNutriments } from "./open-food-facts.ts";
import { prisma } from "./prisma.ts";
import { attachmentUrl, type PhotoView } from "./api/views.ts";

export type RecipeIngredient = {
  amount: number;
  barcode: string | null;
  brand: string | null;
  metrics: NutrientValues | null;
  name: string;
  nutrimentsPer100g: ProductNutriments;
  unit: AmountUnit;
  // Its weight as listed, in grams (millilitres count as grams); null when that isn't known.
  grams: number | null;
};

export type RecipeContent = {
  // The whole dish once cooked; null when it wasn't weighed.
  cookedWeightGrams: number | null;
  description: string | null;
  items: RecipeIngredient[];
  minutes: number | null;
  name: string;
  // Of one serving.
  perServing: NutrientValues;
  // What the ingredients weigh raw, together; null when one of them has no known weight.
  rawWeightGrams: number | null;
  servings: number;
  steps: string[];
  // Of the whole recipe.
  totals: NutrientValues;
};

// Photos come in the order the person put them.
export type RecipeView = RecipeContent & { createdAt: string; id: string; photos: PhotoView[]; updatedAt: string };

const include = {
  items: { orderBy: { sortOrder: "asc" } },
  photos: { orderBy: [{ position: "asc" }, { createdAt: "asc" }] },
} satisfies Prisma.RecipeInclude;

type RecipeRow = Prisma.RecipeGetPayload<{ include: typeof include }>;

function divide(totals: NutrientValues, servings: number): NutrientValues {
  return Object.fromEntries(
    Object.entries(totals).map(([key, value]) => [key, value === null ? null : Math.round((value / servings) * 10) / 10]),
  ) as NutrientValues;
}

function totalsOf(items: readonly RecipeIngredient[]): NutrientValues {
  return sumNutrients(items.flatMap((item) => (item.metrics ? [item.metrics] : [])));
}

function rawWeight(items: readonly RecipeIngredient[]): number | null {
  if (items.some((item) => item.grams === null)) {
    return null;
  }
  return Math.round(items.reduce((sum, item) => sum + (item.grams ?? 0), 0) * 10) / 10;
}

// The parts of a recipe worked out from its ingredients.
function derived(items: readonly RecipeIngredient[], servings: number) {
  const totals = totalsOf(items);
  return { perServing: divide(totals, servings), rawWeightGrams: rawWeight(items), totals };
}

// What the whole dish weighs, to scale a logged amount of it: cooked if weighed, else raw.
export function recipeWeight(recipe: Pick<RecipeContent, "cookedWeightGrams" | "rawWeightGrams">): number | null {
  return recipe.cookedWeightGrams ?? recipe.rawWeightGrams;
}

// Looks the ingredients up and works out the nutrition, without saving anything.
export async function composeRecipe(input: {
  cookedWeightGrams?: number | null;
  country?: string;
  description?: string | null;
  items: MealItemInput[];
  minutes?: number | null;
  name: string;
  servings: number;
  signal?: AbortSignal;
  steps: string[];
}): Promise<RecipeContent> {
  const resolved = await previewMealItems({ country: input.country, items: input.items, signal: input.signal });
  const items = resolved.map((item) =>
    ingredient({ amount: item.amount, barcode: item.barcode, brand: item.brand, name: item.name, nutriments: item.nutriments, unit: item.unit }),
  );
  return {
    cookedWeightGrams: input.cookedWeightGrams ?? null,
    description: input.description?.trim() || null,
    items,
    minutes: input.minutes ?? null,
    name: input.name.trim(),
    ...derived(items, input.servings),
    servings: input.servings,
    steps: input.steps.map((step) => step.trim()).filter(Boolean),
  };
}

function ingredient(input: {
  amount: number;
  barcode: string | null;
  brand: string | null;
  name: string;
  nutriments: ProductNutriments;
  unit: AmountUnit;
}): RecipeIngredient {
  let computed: { grams: number; metrics: NutrientValues } | null = null;
  try {
    computed = computeItemNutrition({ amount: input.amount, nutriments: input.nutriments, unit: input.unit });
  } catch {
    // A serving whose size isn't known: the ingredient is listed without numbers.
  }
  return {
    amount: input.amount,
    barcode: input.barcode,
    brand: input.brand,
    grams: computed?.grams ?? null,
    metrics: computed?.metrics ?? null,
    name: input.name,
    nutrimentsPer100g: input.nutriments,
    unit: input.unit,
  };
}

function toRecipeView(row: RecipeRow): RecipeView {
  const items = row.items.map((item) =>
    ingredient({ ...item, nutriments: (item.nutrimentsPer100g ?? {}) as ProductNutriments }),
  );
  return {
    cookedWeightGrams: row.cookedWeightGrams,
    createdAt: row.createdAt.toISOString(),
    description: row.description,
    id: row.id,
    items,
    minutes: row.minutes,
    name: row.name,
    ...derived(items, row.servings),
    photos: row.photos.map((photo) => ({ id: photo.id, url: attachmentUrl(photo.attachmentId) })),
    servings: row.servings,
    steps: row.steps,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function createRecipe(userId: string, content: RecipeContent): Promise<RecipeView> {
  return toRecipeView(
    await prisma.recipe.create({
      data: {
        cookedWeightGrams: content.cookedWeightGrams,
        description: content.description,
        items: {
          create: content.items.map(({ grams: _grams, metrics: _metrics, ...item }, sortOrder) => ({
            ...item,
            nutrimentsPer100g: item.nutrimentsPer100g as Prisma.InputJsonValue,
            sortOrder,
          })),
        },
        minutes: content.minutes,
        name: content.name,
        servings: content.servings,
        steps: content.steps,
        userId,
      },
      include,
    }),
  );
}

export async function listRecipes(userId: string): Promise<RecipeView[]> {
  return (await prisma.recipe.findMany({ include, orderBy: { updatedAt: "desc" }, where: { userId } })).map(toRecipeView);
}

export async function getRecipe(userId: string, id: string): Promise<RecipeView | null> {
  const row = await prisma.recipe.findFirst({ include, where: { id, userId } });
  return row ? toRecipeView(row) : null;
}

export async function deleteRecipe(userId: string, id: string): Promise<boolean> {
  return (await prisma.recipe.deleteMany({ where: { id, userId } })).count > 0;
}

export async function setRecipeCookedWeight(userId: string, id: string, cookedWeightGrams: number | null): Promise<RecipeView | null> {
  const { count } = await prisma.recipe.updateMany({ data: { cookedWeightGrams }, where: { id, userId } });
  return count > 0 ? getRecipe(userId, id) : null;
}

// Puts a new list of ingredients in place of the old one: a food swapped, removed or added.
export async function setRecipeItems(userId: string, id: string, items: readonly RecipeIngredient[]): Promise<RecipeView | null> {
  const recipe = await prisma.recipe.findFirst({ select: { id: true }, where: { id, userId } });
  if (!recipe) {
    return null;
  }
  await prisma.$transaction([
    prisma.recipeItem.deleteMany({ where: { recipeId: id } }),
    prisma.recipeItem.createMany({
      data: items.map(({ grams: _grams, metrics: _metrics, ...item }, sortOrder) => ({
        ...item,
        nutrimentsPer100g: item.nutrimentsPer100g as Prisma.InputJsonValue,
        recipeId: id,
        sortOrder,
      })),
    }),
    // Other ingredients weigh something else cooked: the old weight would scale grams of it wrong.
    // Shown first in the list, as a recipe just changed.
    prisma.recipe.update({ data: { cookedWeightGrams: null, updatedAt: new Date() }, where: { id } }),
  ]);
  return getRecipe(userId, id);
}

// Adds an uploaded photo after the recipe's others; adding the same one again changes nothing.
export async function addRecipePhoto(userId: string, id: string, attachmentId: string): Promise<RecipeView | null> {
  const recipe = await prisma.recipe.findFirst({ select: { id: true }, where: { id, userId } });
  if (!recipe) {
    return null;
  }
  const last = await prisma.recipePhoto.aggregate({ _max: { position: true }, where: { recipeId: id } });
  await prisma.recipePhoto.upsert({
    create: { attachmentId, position: (last._max.position ?? -1) + 1, recipeId: id },
    update: {},
    where: { recipeId_attachmentId: { attachmentId, recipeId: id } },
  });
  return getRecipe(userId, id);
}

export async function removeRecipePhoto(userId: string, id: string, photoId: string): Promise<boolean> {
  const recipe = await prisma.recipe.findFirst({ select: { id: true }, where: { id, userId } });
  if (!recipe) {
    return false;
  }
  await prisma.recipePhoto.deleteMany({ where: { id: photoId, recipeId: id } });
  return true;
}

export class RecipePhotoOrderError extends Error {}

// Puts the recipe's photos in the order given, which must name each of them once.
export async function orderRecipePhotos(userId: string, id: string, photoIds: readonly string[]): Promise<RecipeView | null> {
  const recipe = await prisma.recipe.findFirst({ select: { photos: { select: { id: true } } }, where: { id, userId } });
  if (!recipe) {
    return null;
  }
  const known = new Set(recipe.photos.map((photo) => photo.id));
  const given = new Set(photoIds);
  if (given.size !== photoIds.length || given.size !== known.size || photoIds.some((photoId) => !known.has(photoId))) {
    throw new RecipePhotoOrderError("List each of the recipe's photos once.");
  }
  await prisma.$transaction(photoIds.map((photoId, position) => prisma.recipePhoto.update({ data: { position }, where: { id: photoId } })));
  return getRecipe(userId, id);
}

export class RecipeWeightError extends Error {}

// Nutrition per 100 g of the dish, from the whole recipe and what it weighs.
function per100g(totals: NutrientValues, weight: number): ProductNutriments {
  const nutriments: ProductNutriments = {};
  for (const key of NUTRIENT_KEYS) {
    const value = totals[key];
    if (value !== null) {
      nutriments[`${key}100g`] = (value / weight) * 100;
    }
  }
  return nutriments;
}

// Logs an amount of the dish: so many portions, or grams of it as cooked. It goes in the meal as
// one food named after the recipe, measured in grams, with the portion it was picked in kept as
// its serving. Without a known weight, servings are logged as their ingredients instead.
export async function logRecipe(input: {
  date?: string;
  label: MealView["label"];
  recipe: RecipeView;
  userId: string;
} & ({ grams: number; servingLabel?: never; servings?: never } | { grams?: never; servingLabel?: string; servings: number })): Promise<MealView> {
  const { recipe } = input;
  const weight = recipeWeight(recipe);
  if (weight === null || weight <= 0) {
    if (input.grams !== undefined) {
      throw new RecipeWeightError("Weigh the cooked dish to log it in grams.");
    }
    const share = input.servings / recipe.servings;
    return upsertMealItems({
      date: input.date,
      items: recipe.items.map((item) => ({
        amount: Math.max(0.1, Math.round(item.amount * share * 10) / 10),
        barcode: item.barcode ?? undefined,
        brand: item.brand ?? undefined,
        name: item.name,
        nutrimentsPer100g: item.nutrimentsPer100g,
        unit: item.unit,
      })),
      label: input.label,
      userId: input.userId,
    });
  }
  const portion = Math.round((weight / recipe.servings) * 1000) / 1000;
  const grams = input.grams ?? input.servings * portion;
  return upsertMealItems({
    date: input.date,
    items: [
      {
        amount: Math.round(grams * 10) / 10,
        name: recipe.name,
        nutrimentsPer100g: per100g(recipe.totals, weight),
        serving:
          input.grams === undefined
            ? { grams: portion, label: input.servingLabel?.trim() || `servings (${Math.round(portion)} g)` }
            : null,
        unit: "g",
      },
    ],
    label: input.label,
    userId: input.userId,
  });
}
