import { defineTool } from "eve/tools";
import { z } from "zod";
import { mergeFoodResults, searchBasicFoods, searchFoodsHybrid } from "../../lib/api/foods";
import { resolveLookupCountry } from "../lib/resolve-country";

export default defineTool({
  description:
    "Find foods in the whole catalog by name or meaning, plain foods (egg, chicken breast) as well as packaged ones. Returns ids for show_foods, and nutrition per 100 g or ml. Foods with source \"basic\" come first: curated reference values for plain foods; prefer them when the user ate the plain food rather than a specific product. Pass every food you need in one call, one query each in the user's words (up to 6), such as [\"tofu\", \"greek yogurt\"] to compare them or several snack ideas at once.",
  inputSchema: z.object({ queries: z.array(z.string().min(2).max(100)).min(1).max(6) }),
  async execute({ queries }, ctx) {
    const country = await resolveLookupCountry(undefined, ctx);
    const unique = [...new Set(queries.map((query) => query.trim()))];
    // Fewer for each when there are several, so asking for six foods isn't six times as much to read.
    const limit = unique.length > 2 ? 5 : 8;
    const results = await Promise.all(
      unique.map(async (query) => ({
        // The plain food the words name (an apple, white rice) first: curated reference values, so
        // the assistant logs those rather than whichever product happens to share the name.
        foods: mergeFoodResults(searchBasicFoods(query), await searchFoodsHybrid(query, country, limit))
          .slice(0, limit)
          .map(({ brand, id, kcalPer100, name, nutrimentsPer100g, source, unit }) => ({ brand, id, kcalPer100, name, nutrimentsPer100g, source, unit })),
        query,
      })),
    );
    return { results };
  },
});
