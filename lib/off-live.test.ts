import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";

import { fetchOffProductLive, liveLookupEnabled } from "./off-live.ts";

const freeway = {
  brands: "Freeway",
  code: "4335619129849",
  countries_tags: ["en:france", "en:portugal"],
  last_modified_t: 1793196146,
  nutriments: {
    "carbohydrates_100g": 0,
    "energy-kcal_100g": 18,
    "fat_100g": 0,
    "proteins_100g": 4,
    "salt_100g": 0.01,
  },
  product_name: "protein clear drink",
  quantity: "500 ml",
  serving_size: "500 ml",
};

function respond(body: unknown, status = 200) {
  return mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(body), { status }));
}

describe("fetchOffProductLive", () => {
  afterEach(() => {
    mock.restoreAll();
    delete process.env.OFF_LIVE_LOOKUP;
  });

  it("maps a found product, whatever its countries", async () => {
    const fetchMock = respond({ product: freeway, status: 1 });
    const slim = await fetchOffProductLive("4335619129849");
    assert.ok(slim);
    assert.equal(slim.name, "protein clear drink");
    assert.equal(slim.brands, "Freeway");
    assert.equal(slim.nutriments.proteins100g, 4);
    assert.deepEqual(slim.countryCodes, ["fr", "pt"]);
    const [url, init] = fetchMock.mock.calls[0].arguments as [string, RequestInit];
    assert.equal(url, "https://world.openfoodfacts.org/api/v2/product/4335619129849.json");
    assert.match(String((init.headers as Record<string, string>)["User-Agent"]), /^Btrme\//);
  });

  it("returns null when Open Food Facts has no such product", async () => {
    respond({ status: 0, status_verbose: "product not found" }, 404);
    assert.equal(await fetchOffProductLive("4335619129849"), null);
  });

  it("returns null when the answer is for another barcode", async () => {
    respond({ product: { ...freeway, code: "3017624010701" }, status: 1 });
    assert.equal(await fetchOffProductLive("4335619129849"), null);
  });

  it("returns null instead of throwing when the request fails", async () => {
    mock.method(globalThis, "fetch", async () => {
      throw new TypeError("network down");
    });
    assert.equal(await fetchOffProductLive("4335619129849"), null);
  });

  it("can be switched off", () => {
    assert.equal(liveLookupEnabled(), true);
    process.env.OFF_LIVE_LOOKUP = "0";
    assert.equal(liveLookupEnabled(), false);
  });
});
