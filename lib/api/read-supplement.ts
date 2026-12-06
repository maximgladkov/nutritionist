import { gateway, generateText, Output, type ModelMessage } from "ai";
import { traceAiCall } from "../ai-analytics.ts";
import { z } from "zod";
import { STRENGTH_UNITS, SUPPLEMENT_FORMS, type SupplementDraft, type SupplementForm } from "../supplement-lookup.ts";

// Reads a supplement from a photo of its label, or from what the person typed ("magnesium
// glycinate 200 mg, two capsules"). The same quick model as food recognition.
const DEFAULT_MODEL_ID = "anthropic/claude-haiku-5.5";
const READ_TIMEOUT_MS = 30_000;

export type SupplementReader = (input: {
  images: readonly { bytes: Uint8Array; mediaType: string }[];
  locale: string;
  source: "label" | "text";
  text?: string;
}) => Promise<SupplementDraft | null>;

const resultSchema = z.object({
  supplement: z
    .object({
      brand: z.string().nullable().describe("Brand printed on the label or named by the user; null otherwise."),
      count: z.number().positive().nullable().describe("Units in the container (60 capsules); null when not stated."),
      facts: z
        .array(
          z.object({
            amount: z.number().min(0).describe("Amount in ONE unit (one capsule, one gummy, one scoop)."),
            dailyValue: z.number().min(0).nullable().describe("% daily value for one unit; null when not printed."),
            name: z.string().min(1).describe("Ingredient as printed (Vitamin D3, Magnesium)."),
            unit: z.string().min(1).describe("IU, mcg, mg, g or kcal."),
          }),
        )
        .max(40)
        .describe("The supplement facts table, divided down to one unit. Empty for a description."),
      form: z.enum(SUPPLEMENT_FORMS).nullable().describe("How it is taken. effervescent = fizzy tablet; shake = protein shake; tea = herbal tea; injection = pen; other when none fits."),
      name: z.string().min(1).describe("Short product name in the user's language, without the brand (Vitamin D3, Omega-3)."),
      nutrition: z
        .object({
          carbohydrates: z.number().min(0).nullable(),
          energyKcal: z.number().min(0).nullable(),
          fat: z.number().min(0).nullable(),
          fiber: z.number().min(0).nullable(),
          proteins: z.number().min(0).nullable(),
          sugars: z.number().min(0).nullable(),
        })
        .nullable()
        .describe("Calories and macros in grams for ONE unit, only when the label prints them; null otherwise."),
      strength: z.number().positive().nullable().describe("The main ingredient's amount in one unit (1000 for 1000 IU)."),
      strengthUnit: z.enum(STRENGTH_UNITS).nullable(),
      unitGrams: z.number().positive().nullable().describe("Weight of one unit in grams, for powders (a 30 g scoop); null otherwise."),
      unitsPerServing: z.number().positive().describe("Units the label calls one serving (2 for 'serving size: 2 gummies'); 1 when not stated."),
    })
    .nullable()
    .describe("null when the image or text is not a supplement."),
});

const INSTRUCTIONS = {
  label:
    "The image is a dietary supplement's label. Read the product, its form, the supplement facts table and, when printed, calories and macros. Every amount must be for ONE unit: divide by the serving size (a serving of 2 gummies with 1000 IU gives 500 IU).",
  text:
    "The user described a supplement they take. Fill what they said and typical values for the rest of the main ingredient (strength and form). Leave facts empty and nutrition null unless it is a food-like supplement with real calories (protein powder, gummies): then typical values for one unit.",
} as const;

export const readSupplementWithModel: SupplementReader = async (input) => {
  const content: Exclude<ModelMessage["content"], string> = [
    {
      text: [INSTRUCTIONS[input.source], `Answer in the language with code "${input.locale}".`, input.text ? `User's description: ${input.text}` : ""]
        .filter(Boolean)
        .join("\n"),
      type: "text",
    },
    ...input.images.map((image) => ({ data: image.bytes, mediaType: image.mediaType, type: "file" as const })),
  ];
  const modelId = process.env.FOOD_RECOGNITION_MODEL?.trim() || DEFAULT_MODEL_ID;
  const result = await traceAiCall(`supplement_${input.source}`, modelId, () => generateText({
    abortSignal: AbortSignal.timeout(READ_TIMEOUT_MS),
    messages: [{ content, role: "user" }] as ModelMessage[],
    model: gateway(modelId),
    output: Output.object({ schema: resultSchema }),
    providerOptions: { anthropic: { thinking: { type: "disabled" } } },
    system: "You read dietary supplements for a supplement tracker. Never invent barcodes or doses the label doesn't show.",
  }));
  const found = result.output.supplement;
  if (!found) return null;
  const nutrition = found.nutrition
    ? Object.fromEntries(Object.entries(found.nutrition).filter(([, value]) => typeof value === "number" && value > 0))
    : {};
  return {
    barcode: null,
    brand: found.brand?.trim() || null,
    count: found.count ? Math.round(found.count) : null,
    facts: found.facts,
    form: found.form,
    name: found.name.trim(),
    nutrition: Object.keys(nutrition).length > 0 ? nutrition : null,
    source: input.source === "label" ? "label" : "describe",
    strength: found.strength,
    strengthUnit: found.strengthUnit,
    unitGrams: found.unitGrams,
    unitsPerServing: found.unitsPerServing,
  };
};
