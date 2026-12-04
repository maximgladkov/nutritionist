import { isValidBarcode, normalizeBarcode, type Product } from "./open-food-facts-map.ts";

// What a barcode or a label says about a supplement, for the app to show and save. Amounts in
// `facts` and `nutrition` are for one unit (a capsule, a gummy, a scoop).
export const SUPPLEMENT_FORMS = [
  "capsule",
  "tablet",
  "caplet",
  "softgel",
  "gummy",
  "chewable",
  "effervescent",
  "lozenge",
  "powder",
  "sachet",
  "shake",
  "tea",
  "liquid",
  "drops",
  "spray",
  "ampoule",
  "injection",
  "patch",
  "inhaler",
  "other",
] as const;
export type SupplementForm = (typeof SUPPLEMENT_FORMS)[number];
export const STRENGTH_UNITS = ["IU", "mcg", "mg", "g"] as const;
export type StrengthUnit = (typeof STRENGTH_UNITS)[number];

export type SupplementFact = { amount: number; dailyValue: number | null; name: string; unit: string };
export type SupplementNutrition = {
  carbohydrates?: number;
  energyKcal?: number;
  fat?: number;
  fiber?: number;
  proteins?: number;
  sugars?: number;
};

export type SupplementDraft = {
  barcode: string | null;
  brand: string | null;
  // Units in a new bottle, when the label says.
  count: number | null;
  facts: SupplementFact[];
  form: SupplementForm | null;
  name: string;
  nutrition: SupplementNutrition | null;
  source: "dsld" | "off" | "label" | "describe";
  strength: number | null;
  strengthUnit: StrengthUnit | null;
  // Grams in one unit, when known (a 26.7 g scoop).
  unitGrams: number | null;
  // Units the label calls one serving ("2 gummies").
  unitsPerServing: number;
};

export type SupplementBarcodeLookup = (barcode: string, options: { country?: string }) => Promise<SupplementDraft | null>;

const DSLD = "https://api.ods.od.nih.gov/dsld/v9";
const LOOKUP_TIMEOUT_MS = 8_000;

// The 12-digit UPC the US database files labels under: an EAN-13 that starts with 0 is the same code.
export function upcOf(barcode: string): string | null {
  const digits = normalizeBarcode(barcode);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 12) return digits;
  if (digits.length === 13 && digits.startsWith("0")) return digits.slice(1);
  if (digits.length === 14 && digits.startsWith("00")) return digits.slice(2);
  return null;
}

function formFrom(text: string | null | undefined): SupplementForm | null {
  const value = (text ?? "").toLowerCase();
  if (/soft ?gel/.test(value)) return "softgel";
  if (/effervesc|fizz/.test(value)) return "effervescent";
  if (/lozenge|pastille/.test(value)) return "lozenge";
  if (/chewable/.test(value)) return "chewable";
  if (/gumm|jelly|chew/.test(value)) return "gummy";
  if (/capsule|caps\b|vcap/.test(value)) return "capsule";
  if (/caplet/.test(value)) return "caplet";
  if (/tablet|pill/.test(value)) return "tablet";
  if (/sachet|stick ?pack|packet/.test(value)) return "sachet";
  if (/shake|protein powder/.test(value)) return "shake";
  if (/\btea\b|tea ?bag|infusion/.test(value)) return "tea";
  if (/powder|scoop/.test(value)) return "powder";
  if (/spray|mist/.test(value)) return "spray";
  if (/drop/.test(value)) return "drops";
  if (/ampoule|ampul|vial/.test(value)) return "ampoule";
  if (/patch/.test(value)) return "patch";
  if (/liquid|syrup|shot|oil\b/.test(value)) return "liquid";
  return null;
}

function unitFrom(text: string): string {
  const value = text.trim();
  if (/^gram/i.test(value)) return "g";
  if (/^mcg/i.test(value)) return "mcg";
  if (/^mg/i.test(value)) return "mg";
  if (/^iu/i.test(value)) return "IU";
  if (/calorie/i.test(value)) return "kcal";
  return value.replace(/\(s\)/g, "");
}

const round = (value: number) => Math.round(value * 1000) / 1000;

type DsldQuantity = { quantity?: number; servingSizeQuantity?: number; unit?: string; dailyValueTargetGroup?: { percent?: number | null }[] };
type DsldRow = { category?: string; name?: string; quantity?: DsldQuantity[] };
type DsldLabel = {
  brandName?: string | null;
  fullName?: string | null;
  ingredientRows?: DsldRow[];
  netContents?: { quantity?: number; unit?: string }[];
  physicalState?: { langualCodeDescription?: string | null } | null;
  servingSizes?: { minQuantity?: number; notes?: string | null; unit?: string }[];
  servingsPerContainer?: number | string | null;
  upcSku?: string | null;
};

const MACROS: Record<string, keyof SupplementNutrition> = {
  calories: "energyKcal",
  "dietary fiber": "fiber",
  fiber: "fiber",
  protein: "proteins",
  sugar: "sugars",
  sugars: "sugars",
  "total carbohydrate": "carbohydrates",
  "total carbohydrates": "carbohydrates",
  "total fat": "fat",
  "total sugars": "sugars",
};

// A DSLD label as a draft. Quantities on the label are per serving; they're divided down to one
// unit. A powder's serving is measured in grams, so its unit is one serving (a scoop).
export function draftFromDsld(label: DsldLabel, barcode: string): SupplementDraft | null {
  const name = label.fullName?.trim();
  if (!name) return null;
  const serving = label.servingSizes?.[0];
  const servingUnit = (serving?.unit ?? "").toLowerCase();
  const byMass = /^gram/.test(servingUnit);
  const servingQuantity = serving?.minQuantity && serving.minQuantity > 0 ? serving.minQuantity : 1;
  const unitsPerServing = byMass ? 1 : servingQuantity;
  const form = formFrom(label.physicalState?.langualCodeDescription) ?? formFrom(serving?.unit) ?? formFrom(name);
  const facts: SupplementFact[] = [];
  const nutrition: SupplementNutrition = {};
  let strength: { amount: number; unit: StrengthUnit } | null = null;
  for (const row of label.ingredientRows ?? []) {
    const quantity = row.quantity?.[0];
    const rowName = row.name?.trim();
    if (!rowName || !quantity || typeof quantity.quantity !== "number" || quantity.quantity <= 0) continue;
    const unit = unitFrom(quantity.unit ?? "");
    if (unit === "NP") continue;
    const perUnit = round(quantity.quantity / unitsPerServing);
    const macro = MACROS[rowName.toLowerCase()];
    if (macro && (unit === "kcal" || unit === "g")) {
      nutrition[macro] = perUnit;
    }
    const percent = quantity.dailyValueTargetGroup?.[0]?.percent;
    facts.push({ amount: perUnit, dailyValue: typeof percent === "number" ? percent : null, name: rowName, unit });
    if (!strength && !macro && (STRENGTH_UNITS as readonly string[]).includes(unit) && row.category !== "blend") {
      strength = { amount: perUnit, unit: unit as StrengthUnit };
    }
  }
  const net = label.netContents ?? [];
  const sameUnit = net.find((entry) => (entry.unit ?? "").toLowerCase() === servingUnit && typeof entry.quantity === "number");
  const servings = Number(label.servingsPerContainer);
  const count = byMass
    ? Number.isFinite(servings) && servings > 0
      ? servings
      : null
    : (sameUnit?.quantity ?? (Number.isFinite(servings) && servings > 0 ? servings * unitsPerServing : null));
  return {
    barcode,
    brand: label.brandName?.trim() || null,
    count: count && count > 0 ? Math.round(count) : null,
    facts,
    form: byMass ? (form ?? "powder") : form,
    name,
    nutrition: Object.keys(nutrition).length > 0 ? nutrition : null,
    source: "dsld",
    strength: strength?.amount ?? null,
    strengthUnit: strength?.unit ?? null,
    unitGrams: byMass ? servingQuantity : null,
    unitsPerServing,
  };
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`DSLD answered ${response.status}`);
  return response.json();
}

// The label the US database files under this UPC, checked against the code printed on it.
export async function lookupDsld(barcode: string): Promise<SupplementDraft | null> {
  const upc = upcOf(barcode);
  if (!upc) return null;
  const search = (await fetchJson(`${DSLD}/search-filter?q=${upc}&size=5`)) as { hits?: { _id?: string }[] };
  for (const hit of search.hits ?? []) {
    if (!hit._id || !/^\d+$/.test(hit._id)) continue;
    const label = (await fetchJson(`${DSLD}/label/${hit._id}`)) as DsldLabel;
    if (normalizeBarcode(label.upcSku ?? "") !== upc) continue;
    const draft = draftFromDsld(label, normalizeBarcode(barcode));
    if (draft) return draft;
  }
  return null;
}

const SERVING_GRAMS = /(\d+(?:[.,]\d+)?)\s*(g|ml)\b/i;

// An Open Food Facts product (protein powders, drinks, gummies sold in shops) as a draft: one unit
// is one serving, and its nutrition comes from the per-100 g values.
export function draftFromProduct(product: Product): SupplementDraft | null {
  const name = product.name?.trim();
  if (!name) return null;
  const match = product.servingSize ? SERVING_GRAMS.exec(product.servingSize) : null;
  const unitGrams = match ? Number(match[1]!.replace(",", ".")) : null;
  const per100 = product.nutriments;
  const scale = (value: number | undefined) => (value === undefined || unitGrams === null ? undefined : round((value * unitGrams) / 100));
  const nutrition: SupplementNutrition = {
    carbohydrates: scale(per100.carbohydrates100g ?? per100.carbohydrates100ml),
    energyKcal: scale(per100.energyKcal100g ?? per100.energyKcal100ml),
    fat: scale(per100.fat100g ?? per100.fat100ml),
    fiber: scale(per100.fiber100g ?? per100.fiber100ml),
    proteins: scale(per100.proteins100g ?? per100.proteins100ml),
    sugars: scale(per100.sugars100g ?? per100.sugars100ml),
  };
  const known = Object.fromEntries(Object.entries(nutrition).filter(([, value]) => value !== undefined)) as SupplementNutrition;
  return {
    barcode: product.barcode,
    brand: product.brands?.split(",")[0]?.trim() || null,
    count: null,
    facts: [],
    form: formFrom(`${name} ${product.servingSize ?? ""}`) ?? (unitGrams ? "powder" : null),
    name,
    nutrition: Object.keys(known).length > 0 ? known : null,
    source: "off",
    strength: null,
    strengthUnit: null,
    unitGrams,
    unitsPerServing: 1,
  };
}

// NIH's Dietary Supplement Label Database first (US labels, with the full facts table), then the
// food catalogue (Open Food Facts and products people saved).
export const lookupSupplementBarcode: SupplementBarcodeLookup = async (barcode, options) => {
  const code = normalizeBarcode(barcode);
  if (!isValidBarcode(code)) return null;
  try {
    const found = await lookupDsld(code);
    if (found) return found;
  } catch (error) {
    console.warn("supplements: DSLD lookup failed", error);
  }
  // Loaded here so the label parsing above stays usable without a database.
  const { resolveProductByBarcode } = await import("./catalog-product.ts");
  const result = await resolveProductByBarcode(code, { country: options.country });
  return result.found ? draftFromProduct(result.product) : null;
};
