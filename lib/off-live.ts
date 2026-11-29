import { slimOffDocument, type SlimOffProduct } from "./off-import.ts";

// Our Open Food Facts copy is refreshed by a daily import and covers only some countries, so a
// barcode it misses may still be on Open Food Facts. Ask it directly; never longer than this.
const LIVE_LOOKUP_TIMEOUT_MS = 4_000;
const OFF_PRODUCT_URL = "https://world.openfoodfacts.org/api/v2/product/";
// Open Food Facts asks API clients to identify themselves.
const USER_AGENT = "Btrme/1.0 (+https://btr.me)";

export function liveLookupEnabled(): boolean {
  return process.env.OFF_LIVE_LOOKUP !== "0";
}

// The product for `barcode` from the Open Food Facts API, or null when it has none (or is slow or
// down: a scan must not hang on it).
export async function fetchOffProductLive(
  barcode: string,
  signal?: AbortSignal,
): Promise<SlimOffProduct | null> {
  const timeout = AbortSignal.timeout(LIVE_LOOKUP_TIMEOUT_MS);
  try {
    const response = await fetch(`${OFF_PRODUCT_URL}${encodeURIComponent(barcode)}.json`, {
      headers: { "User-Agent": USER_AGENT },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      return null;
    }
    const body = (await response.json()) as { product?: unknown; status?: unknown };
    if (body.status !== 1 || typeof body.product !== "object" || body.product === null) {
      return null;
    }
    const slim = slimOffDocument(body.product as Record<string, unknown>, null);
    return slim?.barcode === barcode ? slim : null;
  } catch {
    return null;
  }
}
