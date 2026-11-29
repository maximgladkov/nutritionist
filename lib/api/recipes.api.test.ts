import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { saveRecipe, showFoods, showRecipe } from "../assistant/displays.ts";
import { INFO_SECTIONS, myInfo } from "../assistant/my-info.ts";
import { prisma } from "../prisma.ts";
import { composeRecipe } from "../recipes.ts";
import { groundRecipeItems } from "./routes/analyze.ts";
import { upsertMealItems } from "../meals.ts";
import { api, closeDatabase, installFakes, resetDatabase, seedGenericFood, seedOffProduct, signIn, type Session, givePlan, uploadPng } from "./test/harness.ts";

const ITEMS = [
  { amount: 300, name: "Chicken", nutrimentsPer100g: { energyKcal100g: 200, proteins100g: 30 }, unit: "g" as const },
  { amount: 200, name: "Rice", nutrimentsPer100g: { energyKcal100g: 130, proteins100g: 3 }, unit: "g" as const },
];
const RECIPE = { items: ITEMS, minutes: 25, name: "Chicken rice", servings: 2, steps: ["Cook the rice.", "Fry the chicken."] };

let session: Session;
let other: Session;

beforeEach(async () => {
  installFakes();
  await resetDatabase();
  session = await signIn("cook@example.com");
  other = await signIn("other@example.com");
});
after(closeDatabase);

const create = async () => (await api("POST", "/recipes", { body: RECIPE, token: session.accessToken })).body.recipe;

describe("recipes", () => {
  it("are kept with their nutrition per serving, and only for their owner", async () => {
    const recipe = await create();
    assert.equal(recipe.perServing.energyKcal, 430);
    assert.equal(recipe.perServing.proteins, 48);
    assert.deepEqual(recipe.steps, RECIPE.steps);
    const list = (await api("GET", "/recipes", { token: session.accessToken })).body.recipes;
    assert.deepEqual(list, [recipe]);
    assert.deepEqual((await api("GET", "/recipes", { token: other.accessToken })).body.recipes, []);
    for (const [method, path] of [["GET", ""], ["DELETE", ""], ["POST", "/log"]] as const) {
      const body = method === "POST" ? { label: "lunch" } : undefined;
      assert.equal((await api(method, `/recipes/${recipe.id}${path}`, { body, token: other.accessToken })).status, 404);
    }
    assert.equal((await api("GET", "/recipes")).status, 401);
  });

  it("log as many servings as were eaten, as one food", async () => {
    const recipe = await create();
    assert.equal(recipe.rawWeightGrams, 500);
    assert.equal(recipe.cookedWeightGrams, null);
    const { body, status } = await api("POST", `/recipes/${recipe.id}/log`, { body: { label: "dinner", servings: 0.5 }, token: session.accessToken });
    assert.equal(status, 201, JSON.stringify(body));
    assert.equal(body.meal.items.length, 1);
    const [item] = body.meal.items;
    assert.equal(item.name, "Chicken rice");
    assert.equal(item.amount, 125);
    assert.equal(item.unit, "g");
    assert.deepEqual(item.serving, { grams: 250, label: "servings (250 g)" });
    assert.equal(Math.round(body.meal.totals.energyKcal), 215);
    assert.equal(Math.round(body.meal.totals.proteins), 24);
  });

  it("log a third of a portion", async () => {
    const recipe = await create();
    const { body } = await api("POST", `/recipes/${recipe.id}/log`, {
      body: { label: "lunch", servingLabel: "servings (250 g)", servings: 1 / 3 },
      token: session.accessToken,
    });
    assert.equal(body.meal.items[0].amount, 83.3);
    assert.equal(Math.round(body.meal.totals.energyKcal), 143);
  });

  it("log grams of the cooked dish, scaled by its cooked weight", async () => {
    const recipe = await create();
    // Without a cooked weight the raw ingredients' 500 g stand in: 100 g is a fifth.
    const raw = await api("POST", `/recipes/${recipe.id}/log`, { body: { grams: 100, label: "breakfast" }, token: session.accessToken });
    assert.equal(Math.round(raw.body.meal.totals.energyKcal), 172);
    assert.equal(raw.body.meal.items[0].serving, null);
    const patched = await api("PATCH", `/recipes/${recipe.id}`, { body: { cookedWeightGrams: 400 }, token: session.accessToken });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    assert.equal(patched.body.recipe.cookedWeightGrams, 400);
    // Cooked down to 400 g, 100 g is a quarter of the dish.
    const cooked = await api("POST", `/recipes/${recipe.id}/log`, { body: { grams: 100, label: "dinner" }, token: session.accessToken });
    assert.equal(Math.round(cooked.body.meal.totals.energyKcal), 215);
    assert.equal(Math.round(cooked.body.meal.totals.proteins), 24);
    // A portion is half the cooked dish now.
    const portion = await api("POST", `/recipes/${recipe.id}/log`, { body: { label: "snack", servings: 1 }, token: session.accessToken });
    assert.equal(portion.body.meal.items[0].amount, 200);
    assert.equal(Math.round(portion.body.meal.totals.energyKcal), 430);
    assert.equal((await api("PATCH", `/recipes/${recipe.id}`, { body: { cookedWeightGrams: 400 }, token: other.accessToken })).status, 404);
  });

  it("saves a weight given while logging", async () => {
    const recipe = await create();
    const { body } = await api("POST", `/recipes/${recipe.id}/log`, {
      body: { cookedWeightGrams: 800, grams: 200, label: "dinner" },
      token: session.accessToken,
    });
    assert.equal(Math.round(body.meal.totals.energyKcal), 215);
    assert.equal((await api("GET", `/recipes/${recipe.id}`, { token: session.accessToken })).body.recipe.cookedWeightGrams, 800);
  });

  it("refuses servings and grams together", async () => {
    const recipe = await create();
    const { status } = await api("POST", `/recipes/${recipe.id}/log`, { body: { grams: 100, label: "dinner", servings: 1 }, token: session.accessToken });
    assert.equal(status, 400);
  });

  it("keep photos in the order they're put in", async () => {
    const recipe = await create();
    assert.deepEqual(recipe.photos, []);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const uploadId = await uploadPng(session.accessToken);
      const added = await api("POST", `/recipes/${recipe.id}/photos`, { body: { uploadId }, token: session.accessToken });
      assert.equal(added.status, 201, JSON.stringify(added.body));
      ids.push(added.body.recipe.photos.at(-1).id);
    }
    const listed = (await api("GET", `/recipes/${recipe.id}`, { token: session.accessToken })).body.recipe.photos;
    assert.deepEqual(listed.map((photo: { id: string }) => photo.id), ids);
    assert.match(listed[0].url, /^\/api\/v1\/uploads\/.+\/content$/);
    const reversed = [...ids].reverse();
    const ordered = await api("PUT", `/recipes/${recipe.id}/photos/order`, { body: { photoIds: reversed }, token: session.accessToken });
    assert.equal(ordered.status, 200, JSON.stringify(ordered.body));
    assert.deepEqual(ordered.body.recipe.photos.map((photo: { id: string }) => photo.id), reversed);
    assert.equal((await api("PUT", `/recipes/${recipe.id}/photos/order`, { body: { photoIds: reversed.slice(1) }, token: session.accessToken })).status, 400);
    assert.equal((await api("PUT", `/recipes/${recipe.id}/photos/order`, { body: { photoIds: reversed }, token: other.accessToken })).status, 404);
    const stranger = await uploadPng(other.accessToken);
    assert.equal((await api("POST", `/recipes/${recipe.id}/photos`, { body: { uploadId: stranger }, token: session.accessToken })).status, 404);
    assert.equal((await api("DELETE", `/recipes/${recipe.id}/photos/${ids[1]}`, { token: session.accessToken })).status, 204);
    const left = (await api("GET", `/recipes/${recipe.id}`, { token: session.accessToken })).body.recipe.photos;
    assert.deepEqual(left.map((photo: { id: string }) => photo.id), [ids[2], ids[0]]);
  });

  it("can be deleted, leaving what was logged", async () => {
    const recipe = await create();
    await api("POST", `/recipes/${recipe.id}/log`, { body: { label: "dinner" }, token: session.accessToken });
    assert.equal((await api("DELETE", `/recipes/${recipe.id}`, { token: session.accessToken })).status, 204);
    assert.equal((await api("GET", `/recipes/${recipe.id}`, { token: session.accessToken })).status, 404);
    assert.equal(await prisma.mealItem.count({ where: { meal: { userId: session.userId } } }), 1);
  });

  it("has its ingredients swapped, removed and added, with the nutrition worked out again", async () => {
    const created = await create();
    await api("PATCH", `/recipes/${created.id}`, { body: { cookedWeightGrams: 400 }, token: session.accessToken });
    const recipe = created;
    const [chicken] = recipe.items;
    const items = [
      // Kept as it was.
      { amount: chicken.amount, name: chicken.name, nutrimentsPer100g: chicken.nutrimentsPer100g, unit: chicken.unit },
      // Rice swapped for a plain food from the catalog, by its id.
      { amount: 150, foodId: "basic:potato-boiled", unit: "g" },
      // One added.
      { amount: 10, name: "Olive oil", nutrimentsPer100g: { energyKcal100g: 884 }, unit: "g" },
    ];
    const { body, status } = await api("PUT", `/recipes/${recipe.id}/items`, { body: { items }, token: session.accessToken });
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.recipe.items.map((item: { name: string }) => item.name), ["Chicken", body.recipe.items[1].name, "Olive oil"]);
    assert.match(body.recipe.items[1].name, /potato/i);
    assert.ok(body.recipe.items[1].metrics.energyKcal > 100, "the catalog's values");
    assert.ok(body.recipe.perServing.energyKcal > recipe.perServing.energyKcal - 130);
    assert.equal(body.recipe.steps.length, 2);
    assert.equal(body.recipe.cookedWeightGrams, null, "weighed with other ingredients");
    assert.equal((await api("PUT", `/recipes/${recipe.id}/items`, { body: { items }, token: other.accessToken })).status, 404);
    assert.equal((await api("GET", `/recipes/${recipe.id}`, { token: session.accessToken })).body.recipe.items.length, 3);
  });
});

describe("a plain food in servings", () => {
  it("is its household portion in grams when no serving size is known", async () => {
    const { body, status } = await api("POST", "/recipes", {
      body: { ...RECIPE, items: [{ amount: 1, name: "Banana", nutrimentsPer100g: { energyKcal100g: 89 }, unit: "serving" }] },
      token: session.accessToken,
    });
    assert.equal(status, 201, JSON.stringify(body));
    const [banana] = body.recipe.items;
    assert.equal(banana.unit, "g");
    assert.ok(banana.amount > 80 && banana.amount < 160, String(banana.amount));
    assert.ok(banana.metrics.energyKcal > 70);
  });
});

describe("a suggested recipe", () => {
  it("has its plain ingredients found in the catalog, keeping its own names", async () => {
    const items = await groundRecipeItems(
      [
        { amount: 150, name: "Banana", nutrimentsPer100g: { energyKcal100g: 95 }, unit: "g" },
        { amount: 2, name: "Huevo", unit: "serving" },
        { amount: 1, barcode: "4006381333931", name: "Cereal", unit: "serving" },
        { amount: 50, name: "Grandma's secret sauce", nutrimentsPer100g: { energyKcal100g: 120 }, unit: "g" },
      ],
      undefined,
    );
    assert.equal(items[0]?.name, "Banana");
    // The AI's guess gives way to the catalogue's banana, USDA's 89 kcal.
    assert.equal(items[0]?.nutrimentsPer100g?.energyKcal100g, 89);
    // Two eggs with no numbers at all: the catalogue's egg, its own name kept.
    assert.equal(items[1]?.name, "Huevo");
    assert.equal(items[1]?.unit, "g");
    assert.ok((items[1]?.amount ?? 0) > 80 && (items[1]?.amount ?? 0) < 130, "two eggs in grams");
    assert.ok((items[1]?.nutrimentsPer100g?.energyKcal100g ?? 0) > 120, JSON.stringify(items[1]));
    assert.equal(items[2]?.barcode, "4006381333931", "a product stays as it is");
    assert.equal(items[3]?.nutrimentsPer100g?.energyKcal100g, 120, "nothing matches: the AI's values stay");
  });

  it("is saved once, by its own person, and only when asked", async () => {
    const recipe = await composeRecipe(RECIPE);
    const display = await showRecipe({ callId: "r", recipe, sessionId: "s", userId: session.userId });
    assert.equal(await prisma.recipe.count(), 0);
    const path = `/assistant/displays/${display.id}/save`;
    assert.equal((await api("POST", path, { token: other.accessToken })).status, 404);
    const [a, b] = await Promise.all([api("POST", path, { token: session.accessToken }), api("POST", path, { token: session.accessToken })]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal(await prisma.recipe.count(), 1);
    const again = await saveRecipe({ id: display.id, userId: session.userId });
    const saved = await prisma.recipe.findFirstOrThrow();
    assert.equal(again?.display.kind === "recipe" && again.display.recipeId, saved.id);
    assert.equal(saved.name, "Chicken rice");
  });
});

describe("foods and recipes in the conversation", () => {
  it("come in their own field, so older apps never meet them", async () => {
    await seedOffProduct({ barcode: "5449000000996", name: "Cola", nutriments: { energyKcal100ml: 42, proteins100ml: 0 } });
    await seedGenericFood({ id: "usda:1", name: "Egg", nutriments: { energyKcal100g: 143, proteins100g: 12.6 } });
    const shown = await showFoods({ callId: "f", foods: [{ amount: 50, id: "usda:1" }, { id: "usda:404" }], sessionId: "s1", userId: session.userId });
    assert.deepEqual(shown.missing, ["usda:404"]);
    assert.ok(shown.display?.kind === "foods");
    assert.equal(shown.display.foods[0]?.name, "Egg");
    assert.equal(shown.display.foods[0]?.favoriteKey, "n:egg");
    assert.equal(Math.round(shown.display.foods[0]?.metrics.energyKcal ?? 0), 72);
    const at = new Date().toISOString();
    await prisma.agentTurn.create({
      data: {
        channel: "app",
        messages: { items: [{ at, text: "Eggs?", type: "user" }, { at, callId: "f", stepIndex: 0, toolName: "show_foods", type: "tool" }], steps: [] },
        sessionId: "s1",
        startedAt: new Date(),
        status: "completed",
        turnId: "t",
        turnSequence: 0,
        userId: session.userId,
      },
    });
    const [turn] = (await api("GET", "/assistant/conversation", { token: session.accessToken })).body.turns;
    assert.deepEqual(turn.cards, []);
    assert.deepEqual(turn.displays, [shown.display]);
  });

  it("shows nothing when none of the foods exist", async () => {
    const shown = await showFoods({ callId: "f", foods: [{ id: "usda:404" }], sessionId: "s1", userId: session.userId });
    assert.equal(shown.display, null);
  });
});

describe("what the agent can read", () => {
  it("is every section, all of it the person's own", async () => {
    await givePlan(other.userId, "pro10");
    const group = (await api("POST", "/groups", { body: { name: "Fit" }, token: other.accessToken })).body.group;
    await prisma.groupMember.create({ data: { groupId: group.id, role: "member", userId: session.userId } });
    const third = await signIn("third@example.com");
    await prisma.groupMember.create({ data: { groupId: group.id, role: "member", userId: third.userId } });
    const note = (toUserId: string, body: string) => prisma.groupMessage.create({ data: { body, fromUserId: other.userId, groupId: group.id, toUserId } });
    await note(session.userId, "For me");
    await note(third.userId, "Not for me");
    await create();
    await upsertMealItems({ items: [ITEMS[0]!], label: "lunch", userId: session.userId });
    await api("PATCH", "/me", { body: { birthDate: "1990-06-15", heightCm: 170 }, token: session.accessToken });
    await api("POST", "/me/weights", { body: { weightKg: 70 }, token: session.accessToken });

    const info = await myInfo(session.userId, INFO_SECTIONS, new Date("2026-03-10T12:00:00Z"));
    assert.deepEqual(Object.keys(info).sort(), [...INFO_SECTIONS].sort());
    const profile = info.profile as { age: number; currentWeightKg: number; heightCm: number };
    assert.deepEqual([profile.age, profile.heightCm, profile.currentWeightKg], [35, 170, 70]);
    assert.deepEqual((info.coach_comments as { text: string }[]).map((row) => row.text), ["For me"]);
    assert.deepEqual((info.recipes as { name: string }[]).map((row) => row.name), ["Chicken rice"]);
    const everything = JSON.stringify(info);
    for (const secret of ["Not for me", "@example.com", third.userId, other.userId, group.id]) {
      assert.ok(!everything.includes(secret), secret);
    }
    const theirs = JSON.stringify(await myInfo(third.userId, INFO_SECTIONS, new Date()));
    assert.ok(!theirs.includes("For me\"") && !theirs.includes("Chicken rice"));
  });

  it("loses the coach's comments when the person leaves the group", async () => {
    await givePlan(other.userId, "pro10");
    const group = (await api("POST", "/groups", { body: { name: "Fit" }, token: other.accessToken })).body.group;
    const member = await prisma.groupMember.create({ data: { groupId: group.id, role: "member", userId: session.userId } });
    await prisma.groupMessage.create({ data: { body: "Hi", fromUserId: other.userId, groupId: group.id, toUserId: session.userId } });
    await prisma.groupMember.delete({ where: { id: member.id } });
    assert.deepEqual((await myInfo(session.userId, ["coach_comments", "groups"], new Date())).coach_comments, []);
  });
});
