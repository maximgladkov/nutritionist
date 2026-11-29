import { z } from "zod";
import { findCatalogProductById } from "../../catalog-product.ts";
import { copyMeal, deleteMeal, deleteMealItem, listMeals, updateMealItem, upsertMealItems, type MealItemInput, type MealView } from "../../meals.ts";
import { findGenericFood, isGenericFoodId } from "../../off-product-store.ts";
import { prisma } from "../../prisma.ts";
import { readSummaryContext } from "../../summary.ts";
import { formatDateInTimeZone, localInclusiveDateRange } from "../../timezone.ts";
import { ApiError, invalid, notFound } from "../errors.ts";
import { noContent, readJson } from "../http.ts";
import type { RouteDefinition } from "../router.ts";
import { mealItemInputSchema, mealLabelSchema, servingSchema, ymdSchema, type MealItemInputBody } from "../schemas.ts";
import { mealWithPhotos } from "../views.ts";
import { findBasicFood, isBasicFoodId, userCountry } from "../foods.ts";
import { requireOwnedAttachments } from "./uploads.ts";

const CATALOG_PREFIX = "catalog:";

// `locale`: the language a basic food is named in when the app sent only its id.
export async function toMealItemInputs(items: readonly MealItemInputBody[], locale?: string): Promise<MealItemInput[]> {
  return Promise.all(
    items.map(async (item): Promise<MealItemInput> => {
      const base: MealItemInput = {
        amount: item.amount,
        id: item.id,
        barcode: item.barcode,
        brand: item.brand,
        name: item.name,
        nutrimentsPer100g: item.nutrimentsPer100g,
        serving: item.serving,
        unit: item.unit,
      };
      if (!item.foodId) {
        return base;
      }
      if (isBasicFoodId(item.foodId)) {
        // A basic food is logged by the name the app showed, with the catalogue's values.
        const basic = findBasicFood(item.foodId, locale);
        if (!basic) {
          throw notFound(`Food ${item.foodId} is not in the catalog.`);
        }
        return { ...base, name: base.name ?? basic.name, nutrimentsPer100g: base.nutrimentsPer100g ?? basic.nutrimentsPer100g };
      }
      if (isGenericFoodId(item.foodId)) {
        // A generic reference food is logged by name with its reference values.
        const generic = await findGenericFood(item.foodId);
        if (!generic) {
          throw notFound(`Food ${item.foodId} is not in the catalog.`);
        }
        return { ...base, name: base.name ?? generic.name ?? undefined, nutrimentsPer100g: base.nutrimentsPer100g ?? generic.nutriments };
      }
      if (!item.foodId.startsWith(CATALOG_PREFIX)) {
        return { ...base, barcode: base.barcode ?? item.foodId };
      }
      const product = await findCatalogProductById(item.foodId.slice(CATALOG_PREFIX.length));
      if (!product) {
        throw notFound(`Food ${item.foodId} is not in the catalog.`);
      }
      return {
        ...base,
        barcode: product.barcode ?? undefined,
        brand: base.brand ?? product.brands ?? undefined,
        name: base.name ?? product.name ?? undefined,
        nutrimentsPer100g: base.nutrimentsPer100g ?? product.nutriments,
      };
    }),
  );
}

export async function assertNotFuture(userId: string, date: string | undefined): Promise<void> {
  if (!date) {
    return;
  }
  const ctx = await readSummaryContext(userId);
  if (date > ctx.today) {
    throw invalid("You can't log food for a future day.");
  }
}

async function requireOwnedMeal(userId: string, mealId: string) {
  const meal = await prisma.meal.findFirst({ where: { id: mealId, userId } });
  if (!meal) {
    throw notFound("Meal not found.");
  }
  return meal;
}

async function loadMeal(userId: string, mealId: string): Promise<MealView> {
  const meal = await requireOwnedMeal(userId, mealId);
  const ctx = await readSummaryContext(userId);
  const date = formatDateInTimeZone(meal.eatenAt, ctx.timezone);
  const range = localInclusiveDateRange(ctx.timezone, date, date, 1);
  const { meals } = await listMeals({ from: range.from, to: range.to, userId });
  const found = meals.find((entry) => entry.id === mealId);
  if (!found) {
    throw notFound("Meal not found.");
  }
  return found;
}

export const mealRoutes: RouteDefinition[] = [
  {
    async handler({ locale, request, user }) {
      const body = await readJson(
        request,
        z.object({ date: ymdSchema.optional(), items: z.array(mealItemInputSchema).min(1).max(50), label: mealLabelSchema }),
      );
      await assertNotFuture(user.id, body.date);
      // Retries of a request that already went through send the same client ids: skip those
      // items instead of logging them twice.
      const clientIds = body.items.flatMap((item) => (item.id ? [item.id] : []));
      const existing = clientIds.length
        ? await prisma.mealItem.findMany({ select: { id: true, meal: { select: { id: true, userId: true } } }, where: { id: { in: clientIds } } })
        : [];
      if (existing.some((row) => row.meal.userId !== user.id)) {
        throw new ApiError(409, "id_conflict", "That item id is already taken. Try again.");
      }
      const known = new Set(existing.map((row) => row.id));
      const fresh = body.items.filter((item) => !item.id || !known.has(item.id));
      if (fresh.length === 0 && existing[0]) {
        return { meal: await mealWithPhotos(await loadMeal(user.id, existing[0].meal.id)) };
      }
      const meal = await upsertMealItems({
        country: await userCountry(user.id),
        date: body.date,
        items: await toMealItemInputs(fresh, await locale()),
        label: body.label,
        userId: user.id,
      });
      return { meal: await mealWithPhotos(meal) };
    },
    method: "POST",
    path: "/meals/items",
  },
  {
    async handler({ params, user }) {
      return { meal: await mealWithPhotos(await loadMeal(user.id, params.id ?? "")) };
    },
    method: "GET",
    path: "/meals/:id",
  },
  {
    async handler({ params, user }) {
      await deleteMeal({ mealId: params.id ?? "", userId: user.id });
      return noContent();
    },
    method: "DELETE",
    path: "/meals/:id",
  },
  {
    async handler({ params, request, user }) {
      const body = await readJson(
        request,
        z
          .object({
            amount: z.number().positive().max(10_000).optional(),
            label: mealLabelSchema.optional(),
            serving: servingSchema.nullable().optional(),
          })
          .refine(
            (value) => value.amount !== undefined || value.label !== undefined || value.serving !== undefined,
            "Send an amount, a label or a serving.",
          ),
      );
      const meal = await updateMealItem({
        amount: body.amount,
        itemId: params.id ?? "",
        label: body.label,
        serving: body.serving,
        userId: user.id,
      });
      return { meal: await mealWithPhotos(meal) };
    },
    method: "PATCH",
    path: "/meal-items/:id",
  },
  {
    async handler({ params, user }) {
      const result = await deleteMealItem({ itemId: params.id ?? "", userId: user.id });
      return { mealDeleted: result.mealDeleted, mealId: result.mealId };
    },
    method: "DELETE",
    path: "/meal-items/:id",
  },
  {
    async handler({ params, request, user }) {
      const body = await readJson(request, z.object({ date: ymdSchema, label: mealLabelSchema }));
      await assertNotFuture(user.id, body.date);
      const source = await requireOwnedMeal(user.id, params.id ?? "");
      const ctx = await readSummaryContext(user.id);
      const result = await copyMeal({
        asLabel: body.label,
        date: body.date,
        from: formatDateInTimeZone(source.eatenAt, ctx.timezone),
        label: source.label,
        userId: user.id,
      });
      if (!result.copied) {
        throw new ApiError(409, "not_copied", result.reason);
      }
      return { meal: await mealWithPhotos(result.meal) };
    },
    method: "POST",
    path: "/meals/:id/copy",
  },
  {
    async handler({ params, request, user }) {
      const body = await readJson(request, z.object({ uploadId: z.string().min(1) }));
      const meal = await requireOwnedMeal(user.id, params.id ?? "");
      await requireOwnedAttachments(user.id, [body.uploadId]);
      // A new photo goes after the ones already there.
      const last = await prisma.mealPhoto.aggregate({ _max: { position: true }, where: { mealId: meal.id } });
      await prisma.mealPhoto.upsert({
        create: { attachmentId: body.uploadId, mealId: meal.id, position: (last._max.position ?? -1) + 1 },
        update: {},
        where: { mealId_attachmentId: { attachmentId: body.uploadId, mealId: meal.id } },
      });
      return { meal: await mealWithPhotos(await loadMeal(user.id, meal.id)) };
    },
    method: "POST",
    path: "/meals/:id/photos",
  },
  {
    async handler({ params, user }) {
      await requireOwnedMeal(user.id, params.id ?? "");
      await prisma.mealPhoto.deleteMany({ where: { id: params.photoId, mealId: params.id } });
      return noContent();
    },
    method: "DELETE",
    path: "/meals/:id/photos/:photoId",
  },
  {
    // Puts the meal's photos in the order given; it must name every photo the meal has.
    async handler({ params, request, user }) {
      const body = await readJson(request, z.object({ photoIds: z.array(z.string().min(1)).max(100) }));
      const meal = await requireOwnedMeal(user.id, params.id ?? "");
      const photos = await prisma.mealPhoto.findMany({ select: { id: true }, where: { mealId: meal.id } });
      const known = new Set(photos.map((photo) => photo.id));
      const given = new Set(body.photoIds);
      if (given.size !== body.photoIds.length || given.size !== known.size || body.photoIds.some((id) => !known.has(id))) {
        throw invalid("List each of the meal's photos once.");
      }
      await prisma.$transaction(
        body.photoIds.map((id, position) => prisma.mealPhoto.update({ data: { position }, where: { id } })),
      );
      return { meal: await mealWithPhotos(await loadMeal(user.id, meal.id)) };
    },
    method: "PUT",
    path: "/meals/:id/photos/order",
  },
];
