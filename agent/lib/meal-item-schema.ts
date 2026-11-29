import { z } from "zod";

// Per 100 g. Written out in every food tool's schema, so only the per-100 g names are listed: a drink's
// values can go under them too, and the per-100 ml ones that food searches return are still taken.
export const nutrimentsInputSchema = z
  .object({
    energyKcal100g: z.number().optional(),
    proteins100g: z.number().optional(),
    carbohydrates100g: z.number().optional(),
    sugars100g: z.number().optional(),
    fat100g: z.number().optional(),
    saturatedFat100g: z.number().optional(),
    fiber100g: z.number().optional(),
    salt100g: z.number().optional(),
  })
  .catchall(z.number());

export const mealItemInputSchema = z
  .object({
    barcode: z.string().min(1).nullish().transform((value) => value ?? undefined),
    name: z.string().min(1).nullish().transform((value) => value ?? undefined),
    amount: z.number().positive().max(10000),
    // Left out, it's grams: a whole recipe written again for want of it is seconds of waiting.
    unit: z
      .enum(["g", "ml", "serving"])
      .default("g")
      .describe("Use serving only for a product whose serving size is known; otherwise estimate g or ml, such as about 120 g for a banana."),
    nutrimentsPer100g: nutrimentsInputSchema.optional(),
  })
  .refine((value) => Boolean(value.barcode) || Boolean(value.name), {
    message: "Provide barcode and/or name",
  });

export const mealLabelSchema = z.enum(["breakfast", "lunch", "dinner", "snack", "other"]);
