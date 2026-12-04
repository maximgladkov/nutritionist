import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { draftFromDsld, draftFromProduct, upcOf } from "./supplement-lookup.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./test-fixtures/dsld/${name}`, import.meta.url), "utf8"));

test("an EAN-13 with a leading zero is the UPC the database files it under", () => {
  assert.equal(upcOf("0031604024352"), "031604024352");
  assert.equal(upcOf("031604024352"), "031604024352");
  assert.equal(upcOf("4006381333931"), null);
});

test("gummies: per-gummy facts, strength and bottle count from a DSLD label", () => {
  const draft = draftFromDsld(fixture("label-179633.json"), "031604024352");
  assert.ok(draft);
  assert.equal(draft.name, "Calcium + Vitamin D3 Gummies");
  assert.equal(draft.brand, "Nature Made KIDS FIRST");
  assert.equal(draft.form, "gummy");
  assert.equal(draft.count, 65);
  assert.equal(draft.unitsPerServing, 1);
  assert.deepEqual([draft.strength, draft.strengthUnit], [350, "IU"]);
  assert.equal(draft.nutrition?.energyKcal, 15);
  assert.equal(draft.nutrition?.carbohydrates, 4);
  assert.ok(draft.facts.some((fact) => fact.name === "Calcium" && fact.amount === 250 && fact.unit === "mg" && fact.dailyValue === 25));
});

test("a powder's unit is one scoop, with its grams and servings per tub", () => {
  const draft = draftFromDsld(fixture("label-43052.json"), "021888410217");
  assert.ok(draft);
  assert.equal(draft.form, "powder");
  assert.equal(draft.unitGrams, 26.7);
  assert.equal(draft.count, 15);
  assert.equal(draft.nutrition?.energyKcal, 105);
  assert.equal(draft.nutrition?.proteins, 20);
});

test("an Open Food Facts product: one serving, nutrition scaled from per 100 g", () => {
  const draft = draftFromProduct({
    allergens: null,
    barcode: "5060469986787",
    brands: "Bulk, Other",
    countries: [],
    imageUrl: null,
    ingredients: null,
    name: "Pure Whey Protein",
    novaGroup: null,
    nutriments: { energyKcal100g: 400, proteins100g: 80 },
    nutriscoreGrade: null,
    quantity: "1 kg",
    servingSize: "25 g",
  });
  assert.ok(draft);
  assert.equal(draft.brand, "Bulk");
  assert.equal(draft.unitGrams, 25);
  assert.deepEqual(draft.nutrition, { energyKcal: 100, proteins: 20 });
  assert.equal(draft.source, "off");
});
