import { z } from "zod";
import {
  addRecipePhoto,
  composeRecipe,
  createRecipe,
  deleteRecipe,
  getRecipe,
  listRecipes,
  logRecipe,
  orderRecipePhotos,
  RecipePhotoOrderError,
  RecipeWeightError,
  removeRecipePhoto,
  setRecipeCookedWeight,
  setRecipeItems,
  type RecipeView,
} from "../../recipes.ts";
import { userCountry } from "../foods.ts";
import { invalid, notFound } from "../errors.ts";
import { noContent, readJson } from "../http.ts";
import type { RouteDefinition } from "../router.ts";
import { mealItemInputSchema, mealLabelSchema, ymdSchema } from "../schemas.ts";
import { mealWithPhotos } from "../views.ts";
import { assertNotFuture, toMealItemInputs } from "./meals.ts";
import { requireOwnedAttachments } from "./uploads.ts";

// The whole dish once cooked, in grams.
const cookedWeightSchema = z.number().positive().max(50_000);

const createSchema = z.object({
  cookedWeightGrams: cookedWeightSchema.nullable().optional(),
  description: z.string().trim().max(300).nullable().optional(),
  items: z.array(mealItemInputSchema).min(1).max(30),
  minutes: z.number().int().positive().max(1_440).nullable().optional(),
  name: z.string().trim().min(1, "Name the recipe.").max(80),
  servings: z.number().int().min(1).max(20),
  steps: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
});

// Either so many portions (fractions welcome) or grams of the cooked dish; neither is one portion.
// Weighing the dish while logging saves the weight to the recipe first.
const logSchema = z
  .object({
    cookedWeightGrams: cookedWeightSchema.optional(),
    date: ymdSchema.optional(),
    grams: z.number().positive().max(10_000).optional(),
    label: mealLabelSchema,
    servingLabel: z.string().trim().min(1).max(60).optional(),
    servings: z.number().positive().max(50).optional(),
  })
  .strict()
  .refine((body) => body.grams === undefined || body.servings === undefined, "Log servings or grams, not both.");

async function requireRecipe(userId: string, id: string | undefined): Promise<RecipeView> {
  const recipe = await getRecipe(userId, id ?? "");
  if (!recipe) {
    throw notFound("Recipe not found.");
  }
  return recipe;
}

export const recipeRoutes: RouteDefinition[] = [
  {
    // A photo uploaded through /uploads, added after the recipe's others.
    async handler({ params, request, user }) {
      const body = await readJson(request, z.object({ uploadId: z.string().min(1) }).strict());
      await requireRecipe(user.id, params.id);
      await requireOwnedAttachments(user.id, [body.uploadId]);
      return { recipe: await addRecipePhoto(user.id, params.id ?? "", body.uploadId) };
    },
    method: "POST",
    path: "/recipes/:id/photos",
  },
  {
    // Puts the recipe's photos in the order given; it must name every photo the recipe has.
    async handler({ params, request, user }) {
      const body = await readJson(request, z.object({ photoIds: z.array(z.string().min(1)).max(100) }).strict());
      try {
        const recipe = await orderRecipePhotos(user.id, params.id ?? "", body.photoIds);
        if (!recipe) {
          throw notFound("Recipe not found.");
        }
        return { recipe };
      } catch (error) {
        if (error instanceof RecipePhotoOrderError) {
          throw invalid(error.message);
        }
        throw error;
      }
    },
    method: "PUT",
    path: "/recipes/:id/photos/order",
  },
  {
    async handler({ params, user }) {
      if (!(await removeRecipePhoto(user.id, params.id ?? "", params.photoId ?? ""))) {
        throw notFound("Recipe not found.");
      }
      return noContent();
    },
    method: "DELETE",
    path: "/recipes/:id/photos/:photoId",
  },
  {
    handler: async ({ user }) => ({ recipes: await listRecipes(user.id) }),
    method: "GET",
    path: "/recipes",
  },
  {
    async handler({ locale, request, user }) {
      const { items, ...body } = await readJson(request, createSchema);
      const content = await composeRecipe({ ...body, country: await userCountry(user.id), items: await toMealItemInputs(items, await locale()) });
      return { recipe: await createRecipe(user.id, content) };
    },
    method: "POST",
    path: "/recipes",
  },
  {
    handler: async ({ params, user }) => ({ recipe: await requireRecipe(user.id, params.id) }),
    method: "GET",
    path: "/recipes/:id",
  },
  {
    async handler({ params, request, user }) {
      const body = await readJson(request, z.object({ cookedWeightGrams: cookedWeightSchema.nullable() }).strict());
      const recipe = await setRecipeCookedWeight(user.id, params.id ?? "", body.cookedWeightGrams);
      if (!recipe) {
        throw notFound("Recipe not found.");
      }
      return { recipe };
    },
    method: "PATCH",
    path: "/recipes/:id",
  },
  {
    // The ingredients as the person edited them: a food swapped, removed or added. Foods picked in
    // the app come by id with the catalog's values; the others are sent back as they were.
    async handler({ locale, params, request, user }) {
      const body = await readJson(request, z.object({ items: z.array(mealItemInputSchema).min(1).max(30) }).strict());
      const recipe = await requireRecipe(user.id, params.id);
      const content = await composeRecipe({
        country: await userCountry(user.id),
        items: await toMealItemInputs(body.items, await locale()),
        name: recipe.name,
        servings: recipe.servings,
        steps: recipe.steps,
      });
      const saved = await setRecipeItems(user.id, recipe.id, content.items);
      if (!saved) {
        throw notFound("Recipe not found.");
      }
      return { recipe: saved };
    },
    method: "PUT",
    path: "/recipes/:id/items",
  },
  {
    async handler({ params, user }) {
      if (!(await deleteRecipe(user.id, params.id ?? ""))) {
        throw notFound("Recipe not found.");
      }
      return noContent();
    },
    method: "DELETE",
    path: "/recipes/:id",
  },
  {
    async handler({ params, request, user }) {
      const { cookedWeightGrams, date, grams, label, servingLabel, servings } = await readJson(request, logSchema);
      await assertNotFuture(user.id, date);
      let recipe = await requireRecipe(user.id, params.id);
      if (cookedWeightGrams !== undefined && cookedWeightGrams !== recipe.cookedWeightGrams) {
        recipe = (await setRecipeCookedWeight(user.id, recipe.id, cookedWeightGrams)) ?? recipe;
      }
      try {
        const meal = await logRecipe(
          grams === undefined
            ? { date, label, recipe, servingLabel, servings: servings ?? 1, userId: user.id }
            : { date, grams, label, recipe, userId: user.id },
        );
        return { meal: await mealWithPhotos(meal) };
      } catch (error) {
        if (error instanceof RecipeWeightError) {
          throw invalid(error.message);
        }
        throw error;
      }
    },
    method: "POST",
    path: "/recipes/:id/log",
  },
];
