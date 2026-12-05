import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { mergeUsers } from "../identity.ts";
import { prisma } from "../prisma.ts";
import { shiftYmd } from "../timezone.ts";
import {
  api,
  closeDatabase,
  installFakes,
  resetDatabase,
  setSupplementReader,
  signIn,
  supplementBarcodes,
  type Session,
} from "./test/harness.ts";

let kira: Session;
let other: Session;
let today: string;

async function list(session: Session) {
  const result = await api("GET", "/me/supplements", { token: session.accessToken });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
}

function add(session: Session, body: Record<string, unknown>) {
  return api("POST", "/me/supplements", {
    body: { doses: [{ amount: 1, id: "dose-morning", time: "08:00" }], form: "capsule", frequency: "daily", startedOn: today, ...body },
    token: session.accessToken,
  });
}

function mark(session: Session, id: string, body: Record<string, unknown>) {
  return api("PUT", `/me/supplements/${id}/intakes`, { body: { date: today, doseId: "dose-morning", ...body }, token: session.accessToken });
}

async function diaryKcal(session: Session): Promise<number> {
  const items = await prisma.mealItem.findMany({ select: { energyKcal: true }, where: { meal: { userId: session.userId } } });
  return Math.round(items.reduce((sum, item) => sum + (item.energyKcal ?? 0), 0) * 10) / 10;
}

before(async () => {
  installFakes();
  await resetDatabase();
  kira = await signIn("kira@example.com");
  other = await signIn("other@example.com");
  today = (await list(kira)).today;
});
after(closeDatabase);

describe("supplements", () => {
  it("starts with none, reminders and the check-in on", async () => {
    const view = await list(kira);
    assert.deepEqual(view.supplements, []);
    assert.deepEqual(view.intakes, []);
    assert.deepEqual(view.settings, { checkIn: true, remind: true });
  });

  it("adds a built-in one, and the same one again on a retry", async () => {
    const body = { colour: "#f2c14e", form: "softgel", id: "sup-vitamin-d", name: "Vitamin D3", preset: "vitamin_d3", stock: 10, strength: 1000, strengthUnit: "IU" };
    const first = await add(kira, body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.supplement.source, "preset");
    assert.equal(first.body.supplement.startedOn, today);
    assert.deepEqual(first.body.supplement.doses, [{ amount: 1, id: "dose-morning", time: "08:00" }]);
    assert.equal((await add(kira, body)).status, 201);
    assert.equal((await list(kira)).supplements.length, 1);
  });

  it("checks the schedule", async () => {
    assert.equal((await add(kira, { doses: [], id: "sup-none", name: "None" })).status, 400);
    assert.equal((await add(kira, { doses: [{ amount: 1, id: "d1", time: null }], id: "sup-untimed", name: "Untimed" })).status, 400);
    assert.equal((await add(kira, { days: [], frequency: "days", id: "sup-nodays", name: "No days" })).status, 400);
    assert.equal((await add(kira, { id: "sup-bad-preset", name: "X", preset: "unicorn" })).status, 400);
    const needed = await add(kira, { doses: [{ amount: 2, id: "usual-dose", time: "10:00" }], frequency: "as_needed", id: "sup-melatonin", name: "Melatonin" });
    assert.equal(needed.status, 201, JSON.stringify(needed.body));
    assert.deepEqual(needed.body.supplement.doses, [{ amount: 2, id: "usual-dose", time: null }]);
  });

  it("takes a dose off the stock once, however often it's sent, and puts it back when skipped", async () => {
    const taken = await mark(kira, "sup-vitamin-d", { status: "taken" });
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.equal(taken.body.stock, 9);
    assert.equal(taken.body.intake.status, "taken");
    assert.equal((await mark(kira, "sup-vitamin-d", { status: "taken" })).body.stock, 9);
    assert.equal((await mark(kira, "sup-vitamin-d", { status: "skipped" })).body.stock, 10);
    assert.equal((await mark(kira, "sup-vitamin-d", { status: "skipped" })).body.stock, 10);
    assert.equal((await mark(kira, "sup-vitamin-d", { amount: 2, status: "taken" })).body.stock, 8);
    const back = await mark(kira, "sup-vitamin-d", { status: null });
    assert.equal(back.body.intake, null);
    assert.equal(back.body.stock, 10);
    assert.deepEqual((await list(kira)).intakes, []);
  });

  it("refuses days before it started or still to come, and someone else's supplement", async () => {
    assert.equal((await mark(kira, "sup-vitamin-d", { date: shiftYmd(today, -1), status: "taken" })).status, 400);
    assert.equal((await mark(kira, "sup-vitamin-d", { date: shiftYmd(today, 2), status: "taken" })).status, 400);
    assert.equal((await mark(other, "sup-vitamin-d", { status: "taken" })).status, 404);
    assert.equal((await api("PATCH", "/me/supplements/sup-vitamin-d", { body: { name: "Mine" }, token: other.accessToken })).status, 404);
  });

  it("logs a dose with calories to the diary, and takes it out again", async () => {
    const before = await diaryKcal(kira);
    const gummy = await add(kira, {
      form: "gummy",
      id: "sup-gummy",
      name: "Calcium + D3 Gummies",
      nutrition: { carbohydrates: 4, energyKcal: 15 },
      unitGrams: 4,
    });
    assert.equal(gummy.status, 201, JSON.stringify(gummy.body));
    const at = new Date().toISOString();
    assert.equal((await mark(kira, "sup-gummy", { amount: 2, at, serving: "1 gummy", status: "taken" })).status, 200);
    assert.equal(await diaryKcal(kira), before + 30);
    // A retry doesn't log it twice; a different amount replaces the entry.
    await mark(kira, "sup-gummy", { amount: 2, at, serving: "1 gummy", status: "taken" });
    assert.equal(await diaryKcal(kira), before + 30);
    await mark(kira, "sup-gummy", { amount: 1, at, serving: "1 gummy", status: "taken" });
    assert.equal(await diaryKcal(kira), before + 15);
    const item = await prisma.mealItem.findFirst({ where: { meal: { userId: kira.userId }, name: "Calcium + D3 Gummies" } });
    assert.equal(item?.servingLabel, "1 gummy");
    await mark(kira, "sup-gummy", { status: "skipped" });
    assert.equal(await diaryKcal(kira), before);
  });

  it("doesn't mind a diary entry already removed by hand", async () => {
    await mark(kira, "sup-gummy", { status: "taken" });
    await prisma.mealItem.deleteMany({ where: { meal: { userId: kira.userId } } });
    const back = await mark(kira, "sup-gummy", { status: null });
    assert.equal(back.status, 200, JSON.stringify(back.body));
  });

  it("doesn't log a supplement without calories", async () => {
    await mark(kira, "sup-vitamin-d", { status: "taken" });
    assert.equal(await diaryKcal(kira), 0);
  });

  it("moves the schedule start only when the plan changes", async () => {
    await prisma.supplement.update({ data: { scheduleFrom: shiftYmd(today, -5), startedOn: shiftYmd(today, -5) }, where: { id: "sup-vitamin-d" } });
    const retimed = await api("PATCH", "/me/supplements/sup-vitamin-d", {
      body: { doses: [{ amount: 1, id: "dose-morning", time: "09:30" }] },
      token: kira.accessToken,
    });
    assert.equal(retimed.status, 200, JSON.stringify(retimed.body));
    assert.equal(retimed.body.supplement.scheduleFrom, shiftYmd(today, -5));
    const twice = await api("PATCH", "/me/supplements/sup-vitamin-d", {
      body: { doses: [{ amount: 1, id: "dose-morning", time: "09:30" }, { amount: 1, id: "dose-evening", time: "20:00" }] },
      token: kira.accessToken,
    });
    assert.equal(twice.body.supplement.scheduleFrom, today);
    assert.equal(twice.body.supplement.doses.length, 2);
    // Today's morning dose is still taken.
    assert.equal((await list(kira)).intakes.find((entry: { doseId: string }) => entry.doseId === "dose-morning")?.status, "taken");
  });

  it("refills from the usual bottle or a count", async () => {
    assert.equal((await api("POST", "/me/supplements/sup-gummy/refill", { body: {}, token: kira.accessToken })).status, 400);
    const counted = await api("POST", "/me/supplements/sup-gummy/refill", { body: { count: 60 }, token: kira.accessToken });
    assert.equal(counted.body.supplement.stock, 60);
    assert.equal(counted.body.supplement.bottle, 60);
    const again = await api("POST", "/me/supplements/sup-gummy/refill", { body: {}, token: kira.accessToken });
    assert.equal(again.body.supplement.stock, 120);
  });

  it("saves the two settings in preferences", async () => {
    const saved = await api("PUT", "/me/supplements/settings", { body: { checkIn: false }, token: kira.accessToken });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.settings, { checkIn: false, remind: true });
    assert.deepEqual((await list(kira)).settings, { checkIn: false, remind: true });
  });

  it("finds a barcode, or says it doesn't know it", async () => {
    supplementBarcodes.set("031604024352", {
      barcode: "031604024352",
      brand: "Nature Made",
      count: 65,
      facts: [{ amount: 350, dailyValue: 88, name: "Vitamin D3", unit: "IU" }],
      form: "gummy",
      name: "Calcium + Vitamin D3 Gummies",
      nutrition: { energyKcal: 15 },
      source: "dsld",
      strength: 350,
      strengthUnit: "IU",
      unitGrams: null,
      unitsPerServing: 1,
    });
    const found = await api("GET", "/supplements/barcode/031604024352", { token: kira.accessToken });
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.equal(found.body.supplement.source, "dsld");
    const unknown = await api("GET", "/supplements/barcode/4000000000006", { token: kira.accessToken });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error.code, "supplement_not_found");
  });

  it("reads a description, and says when it isn't a supplement", async () => {
    const seen: string[] = [];
    setSupplementReader(async (input) => {
      seen.push(`${input.source}:${input.text}`);
      return input.text?.includes("magnesium")
        ? { barcode: null, brand: null, count: null, facts: [], form: "capsule", name: "Magnesium", nutrition: null, source: "describe", strength: 200, strengthUnit: "mg", unitGrams: null, unitsPerServing: 1 }
        : null;
    });
    const read = await api("POST", "/supplements/read", { body: { source: "text", text: "magnesium glycinate 200 mg" }, token: kira.accessToken });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.supplement.strength, 200);
    const nothing = await api("POST", "/supplements/read", { body: { source: "text", text: "a sandwich" }, token: kira.accessToken });
    assert.equal(nothing.status, 422);
    assert.deepEqual(seen, ["text:magnesium glycinate 200 mg", "text:a sandwich"]);
  });

  it("reads a label photo the person uploaded", async () => {
    setSupplementReader(async (input) => ({
      barcode: null, brand: "Brand", count: 60, facts: [], form: "tablet", name: `Read ${input.images.length}`, nutrition: null, source: "label", strength: null, strengthUnit: null, unitGrams: null, unitsPerServing: 1,
    }));
    const form = new FormData();
    form.append("file", new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array(60).fill(1)])], "label.jpg", { type: "image/jpeg" }));
    const { uploadId } = (await api("POST", "/uploads", { raw: form, token: kira.accessToken })).body;
    const read = await api("POST", "/supplements/read", { body: { source: "label", uploadIds: [uploadId] }, token: kira.accessToken });
    assert.equal(read.status, 201, JSON.stringify(read.body));
    assert.equal(read.body.supplement.name, "Read 1");
    const theirs = await api("POST", "/supplements/read", { body: { source: "label", uploadIds: [uploadId] }, token: other.accessToken });
    assert.notEqual(theirs.status, 200);
  });

  it("keeps a photo of the packaging, replaces and removes it", async () => {
    const upload = async (session: Session): Promise<string> => {
      const form = new FormData();
      form.append("file", new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array(60).fill(2)])], "box.jpg", { type: "image/jpeg" }));
      return (await api("POST", "/uploads", { raw: form, token: session.accessToken })).body.uploadId;
    };
    const first = await upload(kira);
    const added = await add(kira, { id: "sup-photo", name: "Iron", photoId: first });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.supplement.photoUrl, `/api/v1/uploads/${first}/content`);

    const second = await upload(kira);
    const replaced = await api("PATCH", "/me/supplements/sup-photo", { body: { photoId: second }, token: kira.accessToken });
    assert.equal(replaced.body.supplement.photoUrl, `/api/v1/uploads/${second}/content`);
    assert.equal(await prisma.userAttachment.count({ where: { id: first } }), 0);

    const taken = await add(kira, { id: "sup-photo-2", name: "Zinc", photoId: second });
    assert.equal(taken.status, 400);
    const theirs = await add(other, { id: "sup-photo-3", name: "Zinc", photoId: await upload(kira) });
    assert.equal(theirs.status, 404);

    const removed = await api("PATCH", "/me/supplements/sup-photo", { body: { photoId: null }, token: kira.accessToken });
    assert.equal(removed.body.supplement.photoUrl, null);
    assert.equal(await prisma.userAttachment.count({ where: { id: second } }), 0);
  });

  it("stops one, keeping its history out of the list", async () => {
    assert.equal((await api("DELETE", "/me/supplements/sup-melatonin", { token: kira.accessToken })).status, 204);
    assert.ok(!(await list(kira)).supplements.some((entry: { id: string }) => entry.id === "sup-melatonin"));
    assert.equal((await mark(kira, "sup-melatonin", { doseId: "usual-dose", status: "taken" })).status, 404);
  });

  it("moves supplements when accounts merge", async () => {
    const guest = await signIn("guest@example.com");
    await add(guest, { id: "sup-guest", name: "Zinc" });
    await mark(guest, "sup-guest", { status: "taken" });
    await mergeUsers(kira.userId, guest.userId);
    const view = await list(kira);
    assert.ok(view.supplements.some((entry: { id: string }) => entry.id === "sup-guest"));
    assert.ok(view.intakes.some((entry: { supplementId: string }) => entry.supplementId === "sup-guest"));
  });
});
