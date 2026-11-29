import { defineTool } from "eve/tools";
import { z } from "zod";
import { mergeFoodResults, searchBasicFoods, searchFoodsHybrid } from "../../lib/api/foods";
import { resolveLookupCountry } from "../lib/resolve-country";

export default defineTool({
  description:
    "Find foods in the whole catalog by name or meaning, plain foods (egg, chicken breast) as well as packaged ones. Returns ids for show_foods, and nutrition per 100 g or ml. Foods with source \"basic\" come first: curated reference values for plain foods; prefer them when the user ate the plain food rather than a specific product. Search once per food, in the user's words.",
  inputSchema: z.object({ query: z.string().min(2).max(100) }),
  async execute({ query }, ctx) {
    const country = await resolveLookupCountry(undefined, ctx);
    // The plain food the words name (an apple, white rice) first: curated reference values, so
    // the assistant logs those rather than whichever product happens to share the name.
    const foods = mergeFoodResults(searchBasicFoods(query), await searchFoodsHybrid(query, country, 8)).slice(0, 8);
    return {
      foods: foods.map(({ brand, id, kcalPer100, name, nutrimentsPer100g, source, unit }) => ({ brand, id, kcalPer100, name, nutrimentsPer100g, source, unit })),
    };
  },
});
