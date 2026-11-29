import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { api, closeDatabase, installFakes, resetDatabase, signIn, uploadPng, type Session } from "./test/harness.ts";

let kira: Session;
let sam: Session;
let mealId: string;

const SOUP = { carbohydrates100g: 4.1, energyKcal100g: 22, fat100g: 0.1, proteins100g: 0.9 };

before(async () => {
  installFakes();
  await resetDatabase();
  kira = await signIn("kira@example.com");
  sam = await signIn("sam@example.com");
  await api("PATCH", "/me", { body: { name: "Kira" }, token: kira.accessToken });
  const logged = await api("POST", "/meals/items", {
    body: {
      items: [
        { amount: 250, name: "Chicken soup", nutrimentsPer100g: SOUP, unit: "ml" },
        { amount: 60, brand: "Hacendado", name: "Toast", nutrimentsPer100g: { energyKcal100g: 290, proteins100g: 9 }, unit: "g" },
      ],
      label: "lunch",
    },
    token: kira.accessToken,
  });
  assert.equal(logged.status, 201, JSON.stringify(logged.body));
  mealId = logged.body.meal.id;
});
after(closeDatabase);

describe("sharing a meal", () => {
  it("makes a link that shows the foods to someone else, who adds them to their own meal", async () => {
    const shared = await api("POST", `/meals/${mealId}/share`, { token: kira.accessToken });
    assert.equal(shared.status, 201, JSON.stringify(shared.body));
    const { token, url } = shared.body.share;
    assert.match(url, new RegExp(`/m/${token}$`), "the web page for the share");
    assert.equal(shared.body.share.items.length, 2);

    const seen = await api("GET", `/shared-meals/${token}`, { token: sam.accessToken });
    assert.equal(seen.status, 200);
    assert.equal(seen.body.share.sharedBy, "Kira");
    assert.equal(seen.body.share.label, "lunch");
    assert.deepEqual(seen.body.share.items.map((item: { name: string }) => item.name), ["Chicken soup", "Toast"]);
    assert.equal(Math.round(seen.body.share.totals.energyKcal), 229);

    const added = await api("POST", `/shared-meals/${token}/log`, { body: { label: "dinner" }, token: sam.accessToken });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.meal.label, "dinner");
    assert.deepEqual(added.body.meal.items.map((item: { name: string; amount: number }) => [item.name, item.amount]), [
      ["Chicken soup", 250],
      ["Toast", 60],
    ]);
    const samDiary = await api("GET", "/diary", { token: sam.accessToken });
    assert.equal(samDiary.body.day.meals.length, 1);
  });

  it("keeps what was shared even if the original meal changes", async () => {
    const shared = await api("POST", `/meals/${mealId}/share`, { token: kira.accessToken });
    const meal = await api("GET", "/diary", { token: kira.accessToken });
    const toast = meal.body.day.meals[0].items.find((item: { name: string }) => item.name === "Toast");
    await api("DELETE", `/meal-items/${toast.id}`, { token: kira.accessToken });
    const seen = await api("GET", `/shared-meals/${shared.body.share.token}`, { token: sam.accessToken });
    assert.equal(seen.body.share.items.length, 2);
  });

  it("adds only the foods picked, in the amounts chosen", async () => {
    const shared = await api("POST", `/meals/${mealId}/share`, { token: kira.accessToken });
    const token = shared.body.share.token;
    const added = await api("POST", `/shared-meals/${token}/log`, {
      body: { items: [{ amount: 300, index: 0 }], label: "snack" },
      token: sam.accessToken,
    });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.deepEqual(added.body.meal.items.map((item: { name: string; amount: number }) => [item.name, item.amount]), [["Chicken soup", 300]]);
    const bad = await api("POST", `/shared-meals/${token}/log`, {
      body: { items: [{ amount: 10, index: 9 }], label: "snack" },
      token: sam.accessToken,
    });
    assert.equal(bad.status, 400);
  });

  it("keeps the serving a food was logged in, through edits, copies and shares", async () => {
    const logged = await api("POST", "/meals/items", {
      body: {
        items: [
          {
            amount: 60,
            name: "Rye bread",
            nutrimentsPer100g: { energyKcal100g: 250 },
            serving: { grams: 30, label: "slices (30 g)" },
            unit: "g",
          },
        ],
        label: "breakfast",
      },
      token: kira.accessToken,
    });
    assert.equal(logged.status, 201, JSON.stringify(logged.body));
    const bread = logged.body.meal.items.find((item: { name: string }) => item.name === "Rye bread");
    assert.deepEqual(bread.serving, { grams: 30, label: "slices (30 g)" });

    const shared = await api("POST", `/meals/${logged.body.meal.id}/share`, { token: kira.accessToken });
    const seen = await api("GET", `/shared-meals/${shared.body.share.token}`, { token: sam.accessToken });
    const sharedBread = seen.body.share.items.find((item: { name: string }) => item.name === "Rye bread");
    assert.deepEqual(sharedBread.serving, { grams: 30, label: "slices (30 g)" });
    const added = await api("POST", `/shared-meals/${shared.body.share.token}/log`, { body: { label: "lunch" }, token: sam.accessToken });
    const samBread = added.body.meal.items.find((item: { name: string }) => item.name === "Rye bread");
    assert.deepEqual(samBread.serving, { grams: 30, label: "slices (30 g)" });

    const today = (await api("GET", "/diary", { token: kira.accessToken })).body.today;
    const copied = await api("POST", `/meals/${logged.body.meal.id}/copy`, { body: { date: today, label: "dinner" }, token: kira.accessToken });
    assert.equal(copied.status, 201, JSON.stringify(copied.body));
    const copiedBread = copied.body.meal.items.find((item: { name: string }) => item.name === "Rye bread");
    assert.deepEqual(copiedBread.serving, { grams: 30, label: "slices (30 g)" });

    const cleared = await api("PATCH", `/meal-items/${bread.id}`, { body: { serving: null }, token: kira.accessToken });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.meal.items.find((item: { id: string }) => item.id === bread.id).serving, null);
  });

  it("only shares your own meals, and unknown links say so", async () => {
    const other = await api("POST", `/meals/${mealId}/share`, { token: sam.accessToken });
    assert.equal(other.status, 404);
    const missing = await api("GET", "/shared-meals/nope", { token: sam.accessToken });
    assert.equal(missing.status, 404);
  });

  it("sends links shared before the web page existed to it", async () => {
    const shared = await api("POST", `/meals/${mealId}/share`, { token: kira.accessToken });
    const token = shared.body.share.token;
    const old = await api("GET", `/shared/${token}`);
    assert.equal(old.status, 308);
    assert.match(String(old.headers.get("location")), new RegExp(`/m/${token}$`));
  });

  it("keeps when the meal was eaten", async () => {
    const shared = await api("POST", `/meals/${mealId}/share`, { token: kira.accessToken });
    const diary = await api("GET", "/diary", { token: kira.accessToken });
    const meal = diary.body.day.meals.find((entry: { id: string }) => entry.id === mealId);
    assert.equal(shared.body.share.eatenAt, new Date(meal.eatenAt).toISOString());
  });

  it("shows the meal's photos to anyone with the link, but only those it had when shared", async () => {
    const first = await uploadPng(kira.accessToken);
    const second = await uploadPng(kira.accessToken);
    await api("POST", `/meals/${mealId}/photos`, { body: { uploadId: first }, token: kira.accessToken });
    const withTwo = await api("POST", `/meals/${mealId}/photos`, { body: { uploadId: second }, token: kira.accessToken });
    const [photoA, photoB] = withTwo.body.meal.photos.map((photo: { id: string }) => photo.id);

    const shared = await api("POST", `/meals/${mealId}/share`, { token: kira.accessToken });
    const token = shared.body.share.token;
    const shown = await api("GET", `/shared-meals/${token}/photos/${photoA}`);
    assert.equal(shown.status, 200, "no sign-in needed");
    assert.equal(shown.headers.get("content-type"), "image/png");
    assert.match(String(shown.headers.get("cache-control")), /max-age=300/);

    // Removed from the meal: gone from the share too.
    await api("DELETE", `/meals/${mealId}/photos/${photoB}`, { token: kira.accessToken });
    assert.equal((await api("GET", `/shared-meals/${token}/photos/${photoB}`)).status, 404);

    // Added after sharing: never shows through this link.
    const later = await uploadPng(kira.accessToken);
    const withLater = await api("POST", `/meals/${mealId}/photos`, { body: { uploadId: later }, token: kira.accessToken });
    const laterId = withLater.body.meal.photos.find((photo: { id: string }) => photo.id !== photoA).id;
    assert.equal((await api("GET", `/shared-meals/${token}/photos/${laterId}`)).status, 404);

    // Another meal's photo, or a made-up link, shows nothing.
    const samMeal = await api("POST", "/meals/items", {
      body: { items: [{ amount: 100, name: "Apple", nutrimentsPer100g: { energyKcal100g: 52 }, unit: "g" }], label: "snack" },
      token: sam.accessToken,
    });
    const samPhoto = await api("POST", `/meals/${samMeal.body.meal.id}/photos`, {
      body: { uploadId: await uploadPng(sam.accessToken) },
      token: sam.accessToken,
    });
    assert.equal((await api("GET", `/shared-meals/${token}/photos/${samPhoto.body.meal.photos[0].id}`)).status, 404);
    assert.equal((await api("GET", `/shared-meals/nope/photos/${photoA}`)).status, 404);

    await api("DELETE", `/meals/${mealId}/photos/${photoA}`, { token: kira.accessToken });
    await api("DELETE", `/meals/${mealId}/photos/${laterId}`, { token: kira.accessToken });
  });
});
