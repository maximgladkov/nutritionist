import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BASIC_CATALOGUE } from "./basic-foods/catalogue.ts";
import { BASIC_FOOD_LANGS } from "./basic-foods/types.ts";
import { USDA_VALUES } from "./basic-foods/usda-values.ts";
import { basicPortion, editDistance, foldName, matchBasicFoods, splitNames } from "./basic-foods.ts";
import { readdirSync } from "node:fs";
import { BRAND_NAMES } from "./basic-foods-brands.ts";
import { BASIC_FOOD_IMAGE_IDS } from "./basic-foods/image-ids.ts";
import { BASIC_FOOD_CASES, NO_BASIC_FOOD } from "./basic-foods-cases.ts";

function firstIds(query: string, lang?: (typeof BASIC_FOOD_LANGS)[number]): string[] {
  return matchBasicFoods(query, { lang }).flatMap((match) => match.variants.map((variant) => variant.id));
}

describe("foldName", () => {
  it("ignores case, accents, ё/й and punctuation", () => {
    assert.equal(foldName("Plátano"), "platano");
    assert.equal(foldName("Ёжевика"), "ежевика");
    assert.equal(foldName("Äpfel"), "apfel");
    assert.equal(foldName("flocons d'avoine"), "flocons d avoine");
    assert.equal(foldName("  Pechuga   de pollo "), "pechuga de pollo");
  });

  it("spells out letters NFD keeps", () => {
    assert.equal(foldName("Œuf"), "oeuf");
    assert.equal(foldName("Weißkohl"), "weisskohl");
    assert.equal(foldName("Jabłko"), "jablko");
    assert.equal(foldName("ıspanak"), "ispanak");
  });

  it("keeps Japanese and Korean as written", () => {
    assert.equal(foldName("ごはん"), "ごはん");
    assert.equal(foldName("バナナ"), "バナナ");
    assert.equal(foldName("닭가슴살"), "닭가슴살");
  });
});

describe("editDistance", () => {
  it("counts edits and swapped neighbours, stopping past the limit", () => {
    assert.equal(editDistance("chicken", "chiken", 2), 1);
    assert.equal(editDistance("banana", "bnaana", 2), 1);
    assert.equal(editDistance("мандарин", "мандорин", 2), 1);
    assert.equal(editDistance("apple", "maple", 1), 2);
  });
});

describe("matchBasicFoods", () => {
  it("finds nothing for unrelated text, brands and dishes", () => {
    for (const query of ["", "   ", "Hacendado", "Eiskaffee", "грис", "Рижский бальзам"]) {
      assert.deepEqual(firstIds(query), [], query);
    }
  });

  it("allows no typos in short words", () => {
    assert.deepEqual(firstIds("ris"), []);
    assert.deepEqual(firstIds("ej"), []);
  });

  it("shows a food's forms, the usual one first, and the one named first when a form is named", () => {
    assert.deepEqual(firstIds("рис").slice(0, 2), ["rice-white-dry", "rice-white-cooked"]);
    assert.equal(firstIds("варёный рис")[0], "rice-white-cooked");
    assert.equal(firstIds("рис варёный")[0], "rice-white-cooked");
    assert.equal(firstIds("boiled egg")[0], "egg-boiled");
  });

  it("matches the start of a name while it's typed, only when few foods share it", () => {
    assert.equal(firstIds("мандари")[0], "tangerine-raw");
    assert.deepEqual(firstIds("ma"), []);
  });

  it("prefers the food named in the user's language when a word means several", () => {
    const families = matchBasicFoods("ei", { lang: "de" }).map((match) => match.family.id);
    assert.equal(families[0], "egg");
  });
});

describe("the catalogue", () => {
  it("names every food and form in every app language", () => {
    for (const family of BASIC_CATALOGUE) {
      for (const lang of BASIC_FOOD_LANGS) {
        assert.ok(splitNames(family.names[lang]).length > 0, `${family.id} ${lang}`);
        for (const variant of family.variants) assert.ok(splitNames(variant.names[lang]).length > 0, `${variant.id} ${lang}`);
      }
    }
  });

  it("has values for every form", () => {
    for (const family of BASIC_CATALOGUE) {
      for (const variant of family.variants) {
        const values = variant.usda !== undefined ? USDA_VALUES[variant.usda] : variant.per100;
        assert.ok(values && values.energyKcal100g >= 0, `${variant.id} has no values`);
        assert.ok(variant.usda !== undefined || variant.source, `${variant.id} says where its values come from`);
      }
    }
  });

  // Values typed in by hand (not copied from USDA) have to add up: kcal ≈ 4·protein + 4·carbs +
  // 9·fat. Nori is listed as the Japanese tables print it, from available carbohydrate.
  it("has hand-entered values that add up", () => {
    for (const family of BASIC_CATALOGUE) {
      for (const variant of family.variants) {
        const values = variant.per100;
        if (!values || variant.id === "nori-roasted") continue;
        const estimate = 4 * values.proteins100g + 4 * values.carbohydrates100g + 9 * values.fat100g;
        const tolerance = Math.max(20, 0.15 * values.energyKcal100g);
        assert.ok(Math.abs(values.energyKcal100g - estimate) <= tolerance, `${variant.id}: ${values.energyKcal100g} kcal, macros give ${estimate.toFixed(0)}`);
      }
    }
  });

  it("has a picture file for every food listed with one, and lists only real foods", () => {
    const families = new Set(BASIC_CATALOGUE.map((family) => family.id));
    const files = new Set(readdirSync(new URL("../public/basic-foods/", import.meta.url)).map((name) => name.replace(/\.webp$/, "")));
    for (const id of BASIC_FOOD_IMAGE_IDS) {
      assert.ok(families.has(id), `${id}.webp is not a basic food`);
      assert.ok(files.has(id), `${id}.webp is missing`);
    }
    assert.deepEqual([...files].filter((id) => !BASIC_FOOD_IMAGE_IDS.includes(id)), [], "pictures not in image-ids.ts");
  });

  it("never gives one name to two foods", () => {
    const owners = new Map<string, string>();
    for (const family of BASIC_CATALOGUE) {
      const names = BASIC_FOOD_LANGS.flatMap((lang) => [family.names[lang], ...family.variants.map((variant) => variant.names[lang])]);
      for (const name of new Set(names.flatMap(splitNames).map(foldName))) {
        const owner = owners.get(name);
        assert.ok(!owner || owner === family.id, `"${name}" names both ${owner} and ${family.id}`);
        owners.set(name, family.id);
      }
    }
  });
});

// Brands sit one letter from food words ("Milka", "Mars", "Nespresso"). These few are one letter
// from a real food name in some language and are accepted; any other brand that starts showing
// a card is a regression.
const BRANDS_NEAR_FOOD_WORDS = new Set(["Aneto", "Aranca", "Combino", "Lima", "Lotte", "Maizena", "Mandolé", "Rapunzel", "Siro", "Skandia", "Trias"]);

describe("brands", () => {
  it("put no card above the results", () => {
    const carded = BRAND_NAMES.filter((brand) => !BRANDS_NEAR_FOOD_WORDS.has(brand) && firstIds(brand).length > 0);
    assert.deepEqual(carded, []);
  });
});

// The regression suite: what people type, in every app language, and the form the card must
// show first. Change the ranking or the catalogue and these say what broke.
describe("multilingual basic-food queries", () => {
  for (const [query, expected] of BASIC_FOOD_CASES) {
    it(`${query} → ${expected}`, () => {
      assert.equal(firstIds(query)[0], expected, `${query}: got ${JSON.stringify(firstIds(query))}`);
    });
  }
  for (const query of NO_BASIC_FOOD) {
    it(`${query} → no card`, () => {
      assert.deepEqual(firstIds(query), []);
    });
  }
});

describe("basicPortion", () => {
  it("gives a plain food's household portion in any language", () => {
    const banana = basicPortion("Banana");
    assert.ok(banana && banana.grams > 80 && banana.grams < 160, JSON.stringify(banana));
    assert.equal(banana?.unit, "g");
    assert.deepEqual(basicPortion("банан"), banana);
  });

  it("gives none for a typo, a dish or an unknown name", () => {
    assert.equal(basicPortion("bananna"), null);
    assert.equal(basicPortion("Café cortado"), null);
    assert.equal(basicPortion("Chicken tikka masala"), null);
  });
});
