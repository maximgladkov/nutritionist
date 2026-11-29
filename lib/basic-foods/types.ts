// The basic-foods catalogue: plain, unbranded foods (a tangerine, white rice, an egg) with
// reference nutrition and names in every app language. See lib/basic-foods.ts for the matcher.

export const BASIC_FOOD_LANGS = ["en", "ru", "uk", "es", "de", "fr", "it", "pt", "nl", "pl", "tr", "ja", "ko"] as const;
export type BasicFoodLang = (typeof BASIC_FOOD_LANGS)[number];

// Names in one language, "|"-separated. The first is the display name (natural capitalisation);
// the rest are what people type for it: plurals, common inflections, synonyms, regional names.
// Accents, case and ё/е don't matter for matching, so "platano" needn't be listed next to "plátano".
export type BasicNames = Record<BasicFoodLang, string>;

// Household portions, worded per language in lib/basic-foods/portions.ts.
export type PortionUnit =
  | "piece"
  | "small"
  | "medium"
  | "large"
  | "slice"
  | "cup"
  | "glass"
  | "tbsp"
  | "tsp"
  | "handful"
  | "serving"
  | "clove"
  | "fillet"
  | "bunch"
  | "can";

export type BasicPortion = { grams: number; unit: PortionUnit };

// Per 100 g (or 100 ml for `basis: "ml"`), keyed like product nutriments.
export type BasicNutriments = {
  carbohydrates100g: number;
  energyKcal100g: number;
  fat100g: number;
  fiber100g?: number;
  proteins100g: number;
  salt100g?: number;
  saturatedFat100g?: number;
  sugars100g?: number;
};

// One loggable form of a food ("raw", "boiled", "dry"). Its values come from USDA SR Legacy
// (`usda`, an FDC id; the numbers are copied into lib/basic-foods/usda-values.ts by
// scripts/basic-foods-values.ts) or, for foods USDA lacks, from `per100` with its `source`.
export type BasicVariant = {
  // Unique across the whole catalogue: "rice-white-cooked".
  id: string;
  // Names of this form. The first per language is shown on the card ("Рис белый, варёный").
  // The others select this form directly when typed ("варёный рис", "рис отварной").
  names: BasicNames;
  per100?: BasicNutriments;
  // The amount the card proposes. Omit to propose 100 g.
  portion?: BasicPortion;
  // Where `per100` comes from when it isn't USDA: "ciqual:19024", "gost 31454-2012".
  source?: string;
  usda?: number;
};

export type BasicFamily = {
  // Unique: "rice-white".
  id: string;
  // What people call the food itself ("рис", "rice", "arroz"). Typing one of these shows the
  // family's variants, first one first, so put the form most people log first.
  names: BasicNames;
  variants: BasicVariant[];
  // "ml" for drinks whose values are per 100 ml.
  basis?: "g" | "ml";
};
