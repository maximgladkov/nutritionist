import { isValidBarcode, normalizeBarcode, type Product, type ProductNutriments, type ProductSearchResult } from "./open-food-facts.ts";

const NUTRIMENT_KEYS = [
  "energyKcal100g",
  "proteins100g",
  "carbohydrates100g",
  "sugars100g",
  "fat100g",
  "saturatedFat100g",
  "fiber100g",
  "salt100g",
  "energyKcal100ml",
  "proteins100ml",
  "carbohydrates100ml",
  "sugars100ml",
  "fat100ml",
  "saturatedFat100ml",
  "fiber100ml",
  "salt100ml",
] as const satisfies readonly (keyof ProductNutriments)[];

export { NUTRIMENT_KEYS };

// "generic": a reference food (USDA) rather than a packaged product.
export type ProductSource = "custom-catalog" | "open-food-facts" | "generic";

export type CatalogSearchProduct = Product & {
  hasNutrition: boolean;
  source: ProductSource;
};

export type CatalogSearchResult = {
  count: number;
  page: number;
  products: CatalogSearchProduct[];
};

export type CatalogSaveDecision =
  | { action: "create" }
  | { action: "exists"; product: Product; source: ProductSource }
  | { action: "update"; product: Product };

export function catalogNutrimentsHaveValues(nutriments: ProductNutriments) {
  return NUTRIMENT_KEYS.some((key) => typeof nutriments[key] === "number" && Number.isFinite(nutriments[key]));
}

// Energy is mostly protein (4 kcal/g), carbs (4), fat (9) and fibre (2). Label values whose
// calories those can't account for were misread: 18 kcal with 0 g of everything was a protein
// drink with 4 g protein. Only too little is caught; sweeteners and US-style carbs (fibre
// included) legitimately add up to more. Alcohol, vinegar and the like are the exceptions, which
// savers mark with `caloriesNotFromMacros`.
const MIN_KCAL_TO_CHECK = 10;

export function energyMatchesMacros(nutriments: ProductNutriments): boolean {
  const per = [
    [nutriments.energyKcal100g, nutriments.proteins100g, nutriments.carbohydrates100g, nutriments.fat100g, nutriments.fiber100g],
    [nutriments.energyKcal100ml, nutriments.proteins100ml, nutriments.carbohydrates100ml, nutriments.fat100ml, nutriments.fiber100ml],
  ];
  return per.every(([kcal, protein, carbs, fat, fiber]) => {
    // Only when all three are given: entering just calories and protein is fine.
    if (kcal === undefined || kcal < MIN_KCAL_TO_CHECK || protein === undefined || carbs === undefined || fat === undefined) {
      return true;
    }
    const explained = 4 * protein + 4 * carbs + 9 * fat + 2 * (fiber ?? 0);
    return explained >= kcal * 0.5 - 3;
  });
}

function usable(product: Product | undefined): product is Product {
  return product !== undefined && catalogNutrimentsHaveValues(product.nutriments);
}

function trusted(product: Product | undefined): product is Product {
  return usable(product) && energyMatchesMacros(product.nutriments);
}

export function preferProduct(
  catalog: Product | undefined,
  off: Product | undefined,
): { product: Product; source: ProductSource } | undefined {
  // Our own entry wins, unless its numbers don't add up and Open Food Facts' do.
  if (trusted(catalog) || (usable(catalog) && !trusted(off))) {
    return { product: catalog, source: "custom-catalog" };
  }
  if (usable(off)) {
    return { product: off, source: "open-food-facts" };
  }
  if (catalog) {
    return { product: catalog, source: "custom-catalog" };
  }
  if (off) {
    return { product: off, source: "open-food-facts" };
  }
  return undefined;
}

export function decideCatalogSave(
  catalog: Product | undefined,
  off: Product | undefined,
): CatalogSaveDecision {
  // An entry whose numbers don't add up is corrected by the next save rather than kept.
  if (trusted(catalog)) {
    return { action: "exists", product: catalog, source: "custom-catalog" };
  }
  if (catalog) {
    return { action: "update", product: catalog };
  }
  if (off && catalogNutrimentsHaveValues(off.nutriments)) {
    return { action: "exists", product: off, source: "open-food-facts" };
  }
  return { action: "create" };
}

export function mergeProductSearch(local: Product[], remote: ProductSearchResult): CatalogSearchResult {
  const localByBarcode = indexByBarcode(local);
  const remoteByBarcode = indexByBarcode(remote.products);
  const barcodes: string[] = [...localByBarcode.keys()];
  for (const barcode of remoteByBarcode.keys()) {
    if (!localByBarcode.has(barcode)) {
      barcodes.push(barcode);
    }
  }

  const products: CatalogSearchProduct[] = [];
  for (const barcode of barcodes) {
    const preferred = preferProduct(localByBarcode.get(barcode), remoteByBarcode.get(barcode));
    if (!preferred) {
      continue;
    }
    products.push({
      ...preferred.product,
      hasNutrition: catalogNutrimentsHaveValues(preferred.product.nutriments),
      source: preferred.source,
    });
  }
  for (const product of local) {
    if (product.barcode) {
      continue;
    }
    products.push({
      ...product,
      hasNutrition: catalogNutrimentsHaveValues(product.nutriments),
      source: "custom-catalog",
    });
  }

  return {
    count: products.length,
    page: remote.page,
    products,
  };
}

export function mergeCatalogSearchResults(results: readonly CatalogSearchResult[]): CatalogSearchResult {
  const byKey = new Map<string, CatalogSearchProduct>();
  for (const result of results) {
    for (const product of result.products) {
      const key = catalogProductKey(product);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, product);
        continue;
      }
      const catalog =
        existing.source === "custom-catalog" ? existing : product.source === "custom-catalog" ? product : undefined;
      const off =
        existing.source === "open-food-facts" ? existing : product.source === "open-food-facts" ? product : undefined;
      const preferred = preferProduct(catalog, off);
      if (!preferred) {
        continue;
      }
      byKey.set(key, {
        ...preferred.product,
        hasNutrition: catalogNutrimentsHaveValues(preferred.product.nutriments),
        source: preferred.source,
      });
    }
  }
  const products = [...byKey.values()];
  return {
    count: products.length,
    page: results[0]?.page ?? 1,
    products,
  };
}

export function catalogProductKey(product: {
  barcode: string | null;
  id?: string;
  name?: string | null;
}): string {
  const barcode = product.barcode?.trim() ?? "";
  if (barcode.length > 0) {
    return `b:${barcode}`;
  }
  if (product.id) {
    return `id:${product.id}`;
  }
  return `n:${(product.name ?? "").trim().toLowerCase()}`;
}

export function resolveCatalogBarcode(barcode: string | undefined | null): {
  barcode: string | null;
  ignored: boolean;
} {
  const raw = normalizeBarcode(barcode ?? "");
  if (raw.length === 0) {
    return { barcode: null, ignored: false };
  }
  if (!isValidBarcode(raw)) {
    return { barcode: null, ignored: true };
  }
  return { barcode: raw, ignored: false };
}

export function pickNutriments(value: ProductNutriments | Record<string, unknown>): ProductNutriments {
  const nutriments: ProductNutriments = {};
  for (const key of NUTRIMENT_KEYS) {
    const raw = value[key];
    if (typeof raw === "number" && Number.isFinite(raw)) {
      nutriments[key] = raw;
    }
  }
  return nutriments;
}

function indexByBarcode(products: Product[]) {
  const byBarcode = new Map<string, Product>();
  for (const product of products) {
    const barcode = product.barcode?.trim() ?? "";
    if (barcode.length > 0 && !byBarcode.has(barcode)) {
      byBarcode.set(barcode, product);
    }
  }
  return byBarcode;
}
