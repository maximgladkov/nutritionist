import { defineTool } from "eve/tools";
import { z } from "zod";
import { withAiRequest } from "../../lib/ai-analytics";
import { showRecipe } from "../../lib/assistant/displays";
import { groundRecipeItems } from "../../lib/api/routes/analyze";
import { composeRecipe } from "../../lib/recipes";
import { isAppCaller } from "../lib/app-card";
import { mealItemInputSchema } from "../lib/meal-item-schema";
import { resolveLookupCountry } from "../lib/resolve-country";
import { requireUser } from "../lib/require-user";

export default defineTool({
  description:
    "Suggest a recipe in the app: the answer to what to eat, cook or have for a meal, and to ideas for one. Give it with ingredients for all the servings together and short steps. The caller can save it to their recipes; nothing is saved or logged until they do, so never say it was. Give every ingredient a name in their language and an amount in g or ml; do not look foods up first, since each ingredient is found in the catalog for its nutrition. Pass a barcode only for a product of theirs you already know. Respect foods they avoid or are allergic to. Write it in their language. Only works in the app.",
  inputSchema: z.object({
    description: z.string().max(300).optional(),
    ingredients: z.array(mealItemInputSchema).min(1).max(30),
    minutes: z.number().int().positive().max(1_440).optional(),
    name: z.string().min(1).max(80),
    servings: z.number().int().min(1).max(20),
    steps: z.array(z.string().min(1).max(500)).min(1).max(20),
  }),
  async execute({ description, ingredients, minutes, name, servings, steps }, ctx) {
    const { userId } = await requireUser(ctx);
    if (!isAppCaller(ctx.session)) {
      return { error: "Write the recipe in words instead: recipes only show in the app." };
    }
    const country = await resolveLookupCountry(undefined, ctx);
    // Every ingredient found in the catalog, so the numbers are real ones the app can show and swap.
    // Its catalog lookups call models too: counted for the person, as a trace of their own.
    const items = await withAiRequest({ route: "tool:suggest_recipe", userId }, () => groundRecipeItems(ingredients, country));
    const recipe = await composeRecipe({ country, description, items, minutes, name, servings, signal: ctx.abortSignal, steps });
    return { display: await showRecipe({ callId: ctx.callId, recipe, sessionId: ctx.session.id, userId }) };
  },
});
