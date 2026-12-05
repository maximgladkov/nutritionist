import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "../../../generated/prisma/client.ts";
import { inferMealLabel } from "../../meal-label.ts";
import { callerTimezone, deleteMealItem, MealError, upsertMealItems } from "../../meals.ts";
import { prisma } from "../../prisma.ts";
import { readSummaryContext } from "../../summary.ts";
import { SUPPLEMENT_PRESETS } from "../../supplement-presets.ts";
import { STRENGTH_UNITS, SUPPLEMENT_FORMS, type SupplementForm, type SupplementNutrition } from "../../supplement-lookup.ts";
import { shiftYmd } from "../../timezone.ts";
import { apiDeps } from "../deps.ts";
import { ApiError, invalid, notFound } from "../errors.ts";
import { readJson } from "../http.ts";
import { userCountry } from "../foods.ts";
import type { RouteDefinition } from "../router.ts";
import { ymdSchema } from "../schemas.ts";
import { readPreferences } from "./me.ts";
import { attachmentUrl } from "../views.ts";
import { discardUnusedUpload, readAttachmentBytes, requireOwnedAttachments } from "./uploads.ts";

// Supplements, their schedule and each dose taken or skipped. Like habits, the app works out
// what's due and the analytics from these, so it stays right while changes wait offline.

const MAX_ACTIVE = 40;
const MAX_DOSES = 6;
// How long the app keeps queued changes (its mutation cache age).
const OFFLINE_DAYS = 14;
// Intakes sent with the list: a year and a bit, enough for the detail screen's months.
const HISTORY_DAYS = 400;
// The app's pill colours: the first row, then the second (pink, brown, forest, navy, purple, grey, black).
export const SUPPLEMENT_COLOURS = [
  "#f2c14e",
  "#d9893b",
  "#e46a5a",
  "#7fb7a4",
  "#9cc2ec",
  "#b9a6d8",
  "#f4f1ec",
  "#eea7bf",
  "#8b5e3c",
  "#3f7d5c",
  "#3d5a99",
  "#7b5ea7",
  "#a8a29a",
  "#2b2b2b",
] as const;

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Use an id from the app.");
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a HH:MM time.");
const amountSchema = z.number().positive().max(100);
const doseSchema = z.object({ amount: amountSchema, id: idSchema, time: timeSchema.nullable() }).strict();
const daysSchema = z
  .array(z.number().int().min(0).max(6))
  .max(7)
  .refine((days) => new Set(days).size === days.length, "List each day once.");
const nutritionSchema = z
  .object({
    carbohydrates: z.number().min(0).max(500).optional(),
    energyKcal: z.number().min(0).max(2000).optional(),
    fat: z.number().min(0).max(500).optional(),
    fiber: z.number().min(0).max(500).optional(),
    proteins: z.number().min(0).max(500).optional(),
    sugars: z.number().min(0).max(500).optional(),
  })
  .strict();
const factSchema = z
  .object({
    amount: z.number().min(0).max(1_000_000),
    dailyValue: z.number().min(0).max(100_000).nullable(),
    name: z.string().trim().min(1).max(80),
    unit: z.string().trim().min(1).max(16),
  })
  .strict();

const editable = {
  barcode: z.string().trim().regex(/^\d{8,14}$/).nullable().optional(),
  bottle: z.number().positive().max(10_000).nullable().optional(),
  brand: z.string().trim().max(80).nullable().optional(),
  colour: z.enum(SUPPLEMENT_COLOURS).optional(),
  days: daysSchema.optional(),
  doses: z.array(doseSchema).max(MAX_DOSES).optional(),
  facts: z.array(factSchema).max(40).nullable().optional(),
  form: z.enum(SUPPLEMENT_FORMS).optional(),
  frequency: z.enum(["daily", "days", "as_needed"]).optional(),
  // An upload (POST /uploads) of the packaging, shown instead of the pill picture; null removes it.
  photoId: z.string().trim().min(1).max(64).nullable().optional(),
  // The name in the person's language when it was added; a built-in one is shown from the app's
  // translations, and this is what the diary and the assistant call it.
  name: z.string().trim().min(1).max(80).optional(),
  nutrition: nutritionSchema.nullable().optional(),
  refillAt: z.number().min(0).max(10_000).nullable().optional(),
  remind: z.boolean().optional(),
  source: z.enum(["preset", "dsld", "off", "label", "describe", "manual"]).nullable().optional(),
  stock: z.number().min(0).max(10_000).nullable().optional(),
  strength: z.number().positive().max(1_000_000).nullable().optional(),
  strengthUnit: z.enum(STRENGTH_UNITS).nullable().optional(),
  unitGrams: z.number().positive().max(200).nullable().optional(),
  withFood: z.boolean().optional(),
};

const createSchema = z
  .object({
    ...editable,
    form: editable.form.unwrap(),
    frequency: editable.frequency.unwrap(),
    id: idSchema,
    name: editable.name.unwrap(),
    preset: z.enum(SUPPLEMENT_PRESETS).nullable().optional(),
    startedOn: ymdSchema.optional(),
  })
  .strict();
const updateSchema = z.object(editable).strict();

const intakeSchema = z
  .object({
    // Units taken; the dose's amount when left out.
    amount: amountSchema.optional(),
    // When it was taken, by the phone's clock.
    at: z.string().datetime({ offset: true }).optional(),
    date: ymdSchema,
    doseId: idSchema,
    // How the diary names one unit ("1 gummy"), in the person's language.
    serving: z.string().trim().min(1).max(40).optional(),
    // null takes the answer back.
    status: z.enum(["taken", "skipped"]).nullable(),
  })
  .strict();
const settingsSchema = z.object({ checkIn: z.boolean().optional(), remind: z.boolean().optional() }).strict();
const refillSchema = z.object({ count: z.number().positive().max(10_000).optional() }).strict();
const readSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("label"), uploadIds: z.array(z.string().min(1)).min(1).max(3) }).strict(),
  z.object({ source: z.literal("text"), text: z.string().trim().min(2).max(300) }).strict(),
]);

type Dose = z.infer<typeof doseSchema>;
type SupplementRow = Prisma.SupplementGetPayload<object>;

function dosesOf(row: { doses: Prisma.JsonValue }): Dose[] {
  const parsed = z.array(doseSchema).safeParse(row.doses);
  return parsed.success ? parsed.data : [];
}

// Every scheduled dose has a time and there's at least one; an as-needed one keeps at most one
// dose, its usual amount.
function checkSchedule(input: { days: number[]; doses: Dose[]; frequency: SupplementRow["frequency"] }) {
  const ids = new Set(input.doses.map((dose) => dose.id));
  if (ids.size !== input.doses.length) throw invalid("Give each dose its own id.");
  if (input.frequency === "as_needed") {
    if (input.doses.length > 1) throw invalid("An as-needed supplement has one usual dose.");
    return { days: [], doses: input.doses.map((dose) => ({ ...dose, time: null })), frequency: input.frequency };
  }
  if (input.doses.length === 0) throw invalid("Add at least one dose time.");
  if (input.doses.some((dose) => !dose.time)) throw invalid("Give every dose a time.");
  const doses = [...input.doses].sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
  if (input.frequency === "days") {
    if (input.days.length === 0) throw invalid("Pick at least one day.");
    return { days: [...input.days].sort((a, b) => a - b), doses, frequency: input.frequency };
  }
  return { days: [], doses, frequency: input.frequency };
}

function supplementView(row: SupplementRow) {
  return {
    barcode: row.barcode,
    bottle: row.bottle,
    brand: row.brand,
    colour: row.colour,
    days: row.days,
    doses: dosesOf(row),
    facts: row.facts,
    form: row.form,
    frequency: row.frequency,
    id: row.id,
    name: row.name,
    nutrition: row.nutrition,
    photoUrl: row.photoId ? attachmentUrl(row.photoId) : null,
    position: row.position,
    preset: row.preset,
    refillAt: row.refillAt,
    remind: row.remind,
    scheduleFrom: row.scheduleFrom,
    source: row.source,
    startedOn: row.startedOn,
    stock: row.stock,
    strength: row.strength,
    strengthUnit: row.strengthUnit,
    unitGrams: row.unitGrams,
    withFood: row.withFood,
  };
}

const intakeSelect = { amount: true, at: true, date: true, doseId: true, status: true, supplementId: true } as const;

async function todayFor(userId: string): Promise<string> {
  return (await readSummaryContext(userId)).today;
}

// An upload the person owns and no other supplement shows.
async function checkPhoto(userId: string, photoId: string, supplementId: string): Promise<void> {
  await requireOwnedAttachments(userId, [photoId]);
  const other = await prisma.supplement.findFirst({ select: { id: true }, where: { id: { not: supplementId }, photoId } });
  if (other) throw invalid("Use a new upload for this photo.");
}

async function ownedSupplement(userId: string, id: string): Promise<SupplementRow> {
  const supplement = await prisma.supplement.findFirst({ where: { id, stoppedAt: null, userId } });
  if (!supplement) throw notFound("Supplement not found.");
  return supplement;
}

export function supplementSettings(preferences: unknown) {
  const read = readPreferences(preferences);
  return { checkIn: read.supplementCheckIn ?? true, remind: read.supplementReminders ?? true };
}

export async function supplementsView(userId: string) {
  const today = await todayFor(userId);
  const [supplements, profile] = await Promise.all([
    prisma.supplement.findMany({ orderBy: [{ position: "asc" }, { createdAt: "asc" }], where: { stoppedAt: null, userId } }),
    prisma.userProfile.findUnique({ select: { preferences: true }, where: { userId } }),
  ]);
  const intakes = await prisma.supplementIntake.findMany({
    orderBy: [{ date: "asc" }, { at: "asc" }],
    select: intakeSelect,
    where: { date: { gte: shiftYmd(today, -HISTORY_DAYS) }, supplementId: { in: supplements.map((row) => row.id) }, userId },
  });
  return {
    intakes,
    settings: supplementSettings(profile?.preferences),
    supplements: supplements.map(supplementView),
    today,
  };
}

// One unit's calories and macros as a diary entry: per 100 g from the unit's weight (a usual
// weight for its form when the label doesn't say), with the unit as the serving it's shown in.
const USUAL_UNIT_GRAMS: Record<SupplementForm, number> = {
  ampoule: 10,
  caplet: 1.5,
  capsule: 1,
  chewable: 2,
  drops: 0.05,
  effervescent: 4,
  gummy: 4,
  inhaler: 0.1,
  injection: 1,
  liquid: 5,
  lozenge: 3,
  other: 1,
  patch: 1,
  powder: 10,
  sachet: 5,
  shake: 30,
  softgel: 1.5,
  spray: 0.1,
  tablet: 1.5,
  tea: 2,
};

function hasNutrition(nutrition: SupplementNutrition | null): nutrition is SupplementNutrition {
  return !!nutrition && Object.values(nutrition).some((value) => typeof value === "number" && value > 0);
}

async function logToDiary(
  userId: string,
  supplement: SupplementRow,
  intake: { amount: number; at: Date; date: string; serving?: string },
): Promise<string | null> {
  const nutrition = nutritionSchema.safeParse(supplement.nutrition);
  if (!nutrition.success || !hasNutrition(nutrition.data)) return null;
  const grams = supplement.unitGrams ?? USUAL_UNIT_GRAMS[supplement.form];
  const per100 = (value: number | undefined) => (value === undefined ? undefined : Math.round(((value * 100) / grams) * 100) / 100);
  const id = `sup_${randomBytes(12).toString("hex")}`;
  const timeZone = (await callerTimezone(userId)) ?? "UTC";
  await upsertMealItems({
    country: await userCountry(userId),
    date: intake.date,
    eatenAt: intake.at,
    items: [
      {
        amount: Math.round(intake.amount * grams * 100) / 100,
        brand: supplement.brand ?? undefined,
        id,
        name: supplement.name ?? "Supplement",
        nutrimentsPer100g: {
          carbohydrates100g: per100(nutrition.data.carbohydrates),
          energyKcal100g: per100(nutrition.data.energyKcal),
          fat100g: per100(nutrition.data.fat),
          fiber100g: per100(nutrition.data.fiber),
          proteins100g: per100(nutrition.data.proteins),
          sugars100g: per100(nutrition.data.sugars),
        },
        serving: { grams, label: intake.serving ?? "1" },
        unit: "g",
      },
    ],
    label: inferMealLabel(intake.at, timeZone),
    userId,
  });
  return id;
}

async function unlogFromDiary(userId: string, mealItemId: string | null): Promise<void> {
  if (!mealItemId) return;
  try {
    await deleteMealItem({ itemId: mealItemId, userId });
  } catch (error) {
    // Already removed from the diary by hand.
    if (!(error instanceof MealError)) throw error;
  }
}

export const supplementRoutes: RouteDefinition[] = [
  { handler: async ({ user }) => supplementsView(user.id), method: "GET", path: "/me/supplements" },
  {
    async handler({ request, user }) {
      const body = await readJson(request, settingsSchema);
      const current = await prisma.userProfile.findUnique({ select: { preferences: true }, where: { userId: user.id } });
      const preferences = {
        ...readPreferences(current?.preferences),
        ...(body.checkIn === undefined ? {} : { supplementCheckIn: body.checkIn }),
        ...(body.remind === undefined ? {} : { supplementReminders: body.remind }),
      };
      await prisma.userProfile.upsert({
        create: { preferences, userId: user.id },
        update: { preferences },
        where: { userId: user.id },
      });
      return { settings: supplementSettings(preferences) };
    },
    method: "PUT",
    path: "/me/supplements/settings",
  },
  {
    // Adding one. The id is the app's, so a retry returns the same supplement.
    async handler({ request, user }) {
      const body = await readJson(request, createSchema);
      const existing = await prisma.supplement.findUnique({ where: { id: body.id } });
      if (existing) {
        if (existing.userId !== user.id) throw invalid("Use a new supplement id.");
        return { supplement: supplementView(existing) };
      }
      const schedule = checkSchedule({ days: body.days ?? [], doses: body.doses ?? [], frequency: body.frequency });
      const today = await todayFor(user.id);
      const startedOn =
        body.startedOn && body.startedOn >= shiftYmd(today, -OFFLINE_DAYS) && body.startedOn <= shiftYmd(today, 1)
          ? body.startedOn
          : today;
      const active = await prisma.supplement.count({ where: { stoppedAt: null, userId: user.id } });
      if (active >= MAX_ACTIVE) throw invalid(`Track up to ${MAX_ACTIVE} supplements at a time.`);
      if (body.photoId) await checkPhoto(user.id, body.photoId, body.id);
      const last = await prisma.supplement.aggregate({ _max: { position: true }, where: { userId: user.id } });
      const supplement = await prisma.supplement.create({
        data: {
          ...schedule,
          barcode: body.barcode ?? null,
          bottle: body.bottle ?? null,
          brand: body.brand || null,
          colour: body.colour ?? SUPPLEMENT_COLOURS[0],
          facts: body.facts ?? undefined,
          form: body.form,
          id: body.id,
          name: body.name,
          nutrition: body.nutrition ?? undefined,
          photoId: body.photoId ?? null,
          position: (last._max.position ?? -1) + 1,
          preset: body.preset ?? null,
          refillAt: body.refillAt ?? null,
          remind: body.remind ?? true,
          scheduleFrom: startedOn,
          source: body.source ?? (body.preset ? "preset" : "manual"),
          startedOn,
          stock: body.stock ?? null,
          strength: body.strength ?? null,
          strengthUnit: body.strengthUnit ?? null,
          unitGrams: body.unitGrams ?? null,
          userId: user.id,
          withFood: body.withFood ?? false,
        },
      });
      return { supplement: supplementView(supplement) };
    },
    method: "POST",
    path: "/me/supplements",
  },
  {
    async handler({ params, request, user }) {
      const body = await readJson(request, updateSchema);
      const supplement = await ownedSupplement(user.id, params.id ?? "");
      const { days, doses, frequency, facts, nutrition, ...rest } = body;
      const data: Prisma.SupplementUpdateInput = {};
      for (const [key, value] of Object.entries(rest)) {
        if (value !== undefined) (data as Record<string, unknown>)[key] = key === "brand" ? value || null : value;
      }
      if (facts !== undefined) data.facts = facts ?? (null as unknown as Prisma.InputJsonValue);
      if (nutrition !== undefined) data.nutrition = nutrition ?? (null as unknown as Prisma.InputJsonValue);
      if (days !== undefined || doses !== undefined || frequency !== undefined) {
        const before = { days: supplement.days, doses: dosesOf(supplement), frequency: supplement.frequency };
        const schedule = checkSchedule({
          days: days ?? before.days,
          doses: doses ?? before.doses,
          frequency: frequency ?? before.frequency,
        });
        Object.assign(data, schedule);
        // Days before today aren't judged by the new times or days; a new amount or time for
        // the same dose isn't a new schedule.
        const changedPlan =
          schedule.frequency !== before.frequency ||
          schedule.days.join() !== before.days.join() ||
          schedule.doses.map((dose) => dose.id).sort().join() !== before.doses.map((dose) => dose.id).sort().join();
        if (changedPlan) data.scheduleFrom = await todayFor(user.id);
      }
      if (body.photoId) await checkPhoto(user.id, body.photoId, supplement.id);
      const updated = await prisma.supplement.update({ data, where: { id: supplement.id } });
      if (supplement.photoId && body.photoId !== undefined && body.photoId !== supplement.photoId) {
        await discardUnusedUpload(user.id, supplement.photoId);
      }
      return { supplement: supplementView(updated) };
    },
    method: "PATCH",
    path: "/me/supplements/:id",
  },
  {
    // Stopping one: it leaves the lists; its history is kept.
    async handler({ params, user }) {
      const supplement = await ownedSupplement(user.id, params.id ?? "");
      await prisma.supplement.update({ data: { stoppedAt: new Date() }, where: { id: supplement.id } });
      return null;
    },
    method: "DELETE",
    path: "/me/supplements/:id",
  },
  {
    // A new bottle: its count (or the usual bottle's) is added to what's left.
    async handler({ params, request, user }) {
      const body = await readJson(request, refillSchema);
      const supplement = await ownedSupplement(user.id, params.id ?? "");
      const count = body.count ?? supplement.bottle;
      if (!count) throw invalid("Say how many are in the new bottle.");
      const updated = await prisma.supplement.update({
        data: { bottle: supplement.bottle ?? count, stock: Math.max(0, supplement.stock ?? 0) + count },
        where: { id: supplement.id },
      });
      return { supplement: supplementView(updated) };
    },
    method: "POST",
    path: "/me/supplements/:id/refill",
  },
  {
    // One dose taken, skipped or taken back. What's left in the bottle changes only when the
    // answer does, so a retry or a change of mind counts once. Taking one with calories logs it
    // to the diary; taking it back removes that entry.
    async handler({ params, request, user }) {
      const body = await readJson(request, intakeSchema);
      const supplement = await ownedSupplement(user.id, params.id ?? "");
      if (body.date < supplement.startedOn) throw invalid("That day is before you started it.");
      const today = await todayFor(user.id);
      if (body.date > shiftYmd(today, 1)) throw invalid("That day hasn't come yet.");
      const dose = dosesOf(supplement).find((entry) => entry.id === body.doseId);
      const amount = body.amount ?? dose?.amount ?? 1;
      const key = { supplementId_date_doseId: { date: body.date, doseId: body.doseId, supplementId: supplement.id } };
      const at = body.at ? new Date(body.at) : apiDeps().now();

      const { before, intake } = await prisma.$transaction(async (tx) => {
        const previous = await tx.supplementIntake.findUnique({ where: key });
        const takenBefore = previous?.status === "taken" ? previous.amount : 0;
        const takenNow = body.status === "taken" ? amount : 0;
        if (supplement.stock !== null && takenNow !== takenBefore) {
          await tx.supplement.update({ data: { stock: { increment: takenBefore - takenNow } }, where: { id: supplement.id } });
        }
        if (body.status === null) {
          if (previous) await tx.supplementIntake.delete({ where: key });
          return { before: previous, intake: null };
        }
        const same = previous?.status === body.status && previous.amount === amount;
        const saved = await tx.supplementIntake.upsert({
          create: { amount, at, date: body.date, doseId: body.doseId, status: body.status, supplementId: supplement.id, userId: user.id },
          select: { ...intakeSelect, mealItemId: true },
          update: same ? {} : { amount, at, status: body.status },
          where: key,
        });
        return { before: previous, intake: saved };
      });

      const wasLogged = before?.status === "taken" ? (before.mealItemId ?? null) : null;
      const keepEntry = intake?.status === "taken" && before?.status === "taken" && before.amount === intake.amount && !!wasLogged;
      if (!keepEntry) {
        await unlogFromDiary(user.id, wasLogged);
        let mealItemId: string | null = null;
        if (intake?.status === "taken") {
          mealItemId = await logToDiary(user.id, supplement, { amount, at: intake.at ?? at, date: body.date, serving: body.serving });
        }
        if (intake && (mealItemId || wasLogged)) {
          await prisma.supplementIntake.update({ data: { mealItemId }, where: key });
        }
      }
      const stock = (await prisma.supplement.findUnique({ select: { stock: true }, where: { id: supplement.id } }))?.stock ?? null;
      if (!intake) return { intake: null, stock };
      const { mealItemId: _logged, ...view } = intake;
      return { intake: view, stock };
    },
    method: "PUT",
    path: "/me/supplements/:id/intakes",
  },
  {
    // What a barcode is: the label database's full facts, else a shop product.
    async handler({ params, user }) {
      const code = (params.code ?? "").replace(/\s+/g, "");
      const found = /^\d{8,14}$/.test(code) ? await apiDeps().supplementByBarcode(code, { country: await userCountry(user.id) }) : null;
      if (!found) throw new ApiError(404, "supplement_not_found", "We don't know this barcode. Take a photo of the label instead.");
      return { supplement: found };
    },
    method: "GET",
    path: "/supplements/barcode/:code",
  },
  {
    // Reading a label photo, or what the person typed.
    async handler({ locale, request, user }) {
      const body = await readJson(request, readSchema);
      const images =
        body.source === "label"
          ? await Promise.all(
              (await requireOwnedAttachments(user.id, body.uploadIds)).map(async (row) => ({
                bytes: await readAttachmentBytes(row),
                mediaType: row.mediaType,
              })),
            )
          : [];
      const found = await apiDeps().readSupplement({
        images,
        locale: await locale(),
        source: body.source,
        text: body.source === "text" ? body.text : undefined,
      });
      if (!found) throw new ApiError(422, "not_a_supplement", "We couldn't read a supplement from that. Try again or add it by hand.");
      return { supplement: found };
    },
    method: "POST",
    path: "/supplements/read",
  },
];
