import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "../../../generated/prisma/client.ts";
import { upsertMealItems } from "../../meals.ts";
import { computeItemNutrition, sumNutrients, type NutrientValues } from "../../nutrition.ts";
import type { ProductNutriments } from "../../open-food-facts.ts";
import { prisma } from "../../prisma.ts";
import { invalid, notFound } from "../errors.ts";
import { readJson } from "../http.ts";
import { API_PREFIX, type RouteDefinition } from "../router.ts";
import { mealLabelSchema, ymdSchema } from "../schemas.ts";
import { mealWithPhotos } from "../views.ts";
import { userCountry } from "../foods.ts";
import { apiDeps } from "../deps.ts";
import { assertNotFuture } from "./meals.ts";

// Sharing a meal: the sharer gets a link to send to anyone; the person who opens it sees the foods
// and can add them to one of their own meals. The link carries a copy of the foods as they were, so
// later edits to the original meal don't change what was sent.

type SharedItem = {
  amount: number;
  barcode: string | null;
  brand: string | null;
  name: string;
  nutrimentsPer100g: ProductNutriments;
  // The serving the sharer picked, if any, so the person adding it can use it too.
  serving?: { grams: number; label: string } | null;
  unit: "g" | "ml" | "serving";
};

function nutrimentsOf(value: unknown): ProductNutriments {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as ProductNutriments) : {};
}

function sharedItems(value: Prisma.JsonValue): SharedItem[] {
  return Array.isArray(value) ? (value as unknown as SharedItem[]) : [];
}

function itemMetrics(item: SharedItem): NutrientValues | null {
  try {
    return computeItemNutrition({ amount: item.amount, nutriments: item.nutrimentsPer100g, unit: item.unit }).metrics;
  } catch {
    return null;
  }
}

function newToken(): string {
  return randomBytes(16).toString("base64url");
}

function siteBase(origin: string): string {
  return (process.env.PUBLIC_API_ORIGIN?.trim() || origin).replace(/\/$/, "");
}

// The web page for a share (app/m/[token]); it has a button into the app.
function shareUrl(origin: string, token: string): string {
  return `${siteBase(origin)}/m/${encodeURIComponent(token)}`;
}

export const shareInclude = {
  user: { select: { name: true, profile: { select: { locale: true, timezone: true } } } },
} as const;

export async function findShare(token: string) {
  return prisma.mealShare.findUnique({ include: shareInclude, where: { token } });
}

async function requireShare(token: string) {
  const share = await findShare(token);
  if (!share) {
    throw notFound("This shared meal isn't available.");
  }
  return share;
}

export type ShareRow = NonNullable<Awaited<ReturnType<typeof findShare>>>;

export function toShareView(share: ShareRow) {
  const items = sharedItems(share.items).map((item, index) => ({
    amount: item.amount,
    barcode: item.barcode,
    brand: item.brand,
    id: `${share.token}-${index}`,
    metrics: itemMetrics(item),
    name: item.name,
    nutrimentsPer100g: item.nutrimentsPer100g,
    serving: item.serving ?? null,
    unit: item.unit,
  }));
  return {
    createdAt: share.createdAt.toISOString(),
    eatenAt: share.eatenAt?.toISOString() ?? null,
    items,
    label: share.label,
    sharedBy: share.user.name,
    token: share.token,
    totals: sumNutrients(items.flatMap((item) => (item.metrics ? [item.metrics] : []))),
  };
}

// The meal's photos as they were when it was shared, minus any removed since; photos added to the
// meal later never show. Each is served by the share's own link (below), so it's public only to
// whoever has that link.
export async function sharedMealPhotos(share: Pick<ShareRow, "photoIds">) {
  if (share.photoIds.length === 0) {
    return [];
  }
  const rows = await prisma.mealPhoto.findMany({
    include: { attachment: { select: { blobUrl: true, mediaType: true } } },
    where: { id: { in: share.photoIds } },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return share.photoIds.flatMap((id) => {
    const row = byId.get(id);
    return row ? [{ blobUrl: row.attachment.blobUrl, id: row.id, mediaType: row.attachment.mediaType }] : [];
  });
}

export function sharedMealPhotoPath(token: string, photoId: string): string {
  return `${API_PREFIX}/shared-meals/${encodeURIComponent(token)}/photos/${encodeURIComponent(photoId)}`;
}

export const mealShareRoutes: RouteDefinition[] = [
  {
    async handler({ params, url, user }) {
      const meal = await prisma.meal.findFirst({
        include: {
          items: { orderBy: { createdAt: "asc" } },
          photos: { orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true } },
        },
        where: { id: params.id, userId: user.id },
      });
      if (!meal) {
        throw notFound("Meal not found.");
      }
      if (meal.items.length === 0) {
        throw invalid("That meal has no foods to share.");
      }
      const items: SharedItem[] = meal.items.map((item) => ({
        amount: item.amount,
        barcode: item.barcode,
        brand: item.brand,
        name: item.name,
        nutrimentsPer100g: nutrimentsOf(item.nutrimentsPer100g),
        serving:
          item.servingLabel && item.servingGrams ? { grams: item.servingGrams, label: item.servingLabel } : null,
        unit: item.unit,
      }));
      const share = await prisma.mealShare.create({
        data: {
          eatenAt: meal.eatenAt,
          items: items as unknown as Prisma.InputJsonValue,
          label: meal.label,
          photoIds: meal.photos.map((photo) => photo.id),
          token: newToken(),
          userId: user.id,
        },
        include: shareInclude,
      });
      return { share: { ...toShareView(share), url: shareUrl(url.origin, share.token) } };
    },
    method: "POST",
    path: "/meals/:id/share",
  },
  {
    async handler({ params }) {
      return { share: toShareView(await requireShare(params.token ?? "")) };
    },
    method: "GET",
    path: "/shared-meals/:token",
  },
  {
    async handler({ params, request, user }) {
      const body = await readJson(
        request,
        z.object({
          date: ymdSchema.optional(),
          // The foods to add and how much of each, by their place in the share; all of them, as
          // shared, when left out. Lets the person drop foods or change amounts first.
          items: z
            .array(z.object({ amount: z.number().positive().max(10_000), index: z.number().int().min(0) }))
            .min(1)
            .max(50)
            .optional(),
          label: mealLabelSchema,
        }),
      );
      await assertNotFuture(user.id, body.date);
      const share = await requireShare(params.token ?? "");
      const shared = sharedItems(share.items);
      const picked = body.items
        ? body.items.map(({ amount, index }) => {
            const item = shared[index];
            if (!item) {
              throw invalid(`There's no food ${index + 1} in this shared meal.`);
            }
            return { ...item, amount };
          })
        : shared;
      const meal = await upsertMealItems({
        country: await userCountry(user.id),
        date: body.date,
        items: picked.map((item) => ({
          amount: item.amount,
          barcode: item.barcode ?? undefined,
          brand: item.brand ?? undefined,
          name: item.name,
          // The nutrition as it was shared, so what's added matches what was shown.
          nutrimentsPer100g: item.nutrimentsPer100g,
          serving: item.serving ?? null,
          unit: item.unit,
        })),
        label: body.label,
        userId: user.id,
      });
      return { meal: await mealWithPhotos(meal) };
    },
    method: "POST",
    path: "/shared-meals/:token/log",
  },
  {
    auth: false,
    async handler({ params }) {
      const share = await findShare(params.token ?? "");
      const photoId = params.photoId ?? "";
      if (!share || !share.photoIds.includes(photoId)) {
        return new Response("Not found", { status: 404 });
      }
      const photo = (await sharedMealPhotos({ photoIds: [photoId] }))[0];
      if (!photo) {
        return new Response("Not found", { status: 404 });
      }
      const stored = await apiDeps().blobs.read(photo.blobUrl);
      if (!stored) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(stored.body, {
        headers: {
          // Briefly cached, so a photo removed from the meal stops showing soon.
          "Cache-Control": "public, max-age=300",
          "Content-Type": photo.mediaType || stored.contentType,
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
    method: "GET",
    path: "/shared-meals/:token/photos/:photoId",
  },
  {
    // Links shared before the web page existed point here; they open the page now.
    auth: false,
    async handler({ params, url }) {
      return Response.redirect(shareUrl(url.origin, params.token ?? ""), 308);
    },
    method: "GET",
    path: "/shared/:token",
  },
];
