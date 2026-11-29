import { cache } from "react";
import { findShare, sharedMealPhotoPath, sharedMealPhotos, toShareView } from "@/lib/api/routes/meal-shares";
import { resolveLocale, type Locale } from "@/lib/i18n/locales";

// What the shared meal page (app/m/[token]) and its link preview image show.

export type SharedMealLabel = "breakfast" | "dinner" | "lunch" | "other" | "snack";

export type SharedMealFood = {
  readonly amount: number;
  readonly brand: string | null;
  readonly carbs: number | null;
  readonly fat: number | null;
  readonly kcal: number | null;
  readonly name: string;
  readonly protein: number | null;
  readonly servingLabel: string | null;
  readonly unit: "g" | "ml" | "serving";
};

export type SharedMealPage = {
  // When the meal was eaten (older shares: when it was shared), and whether the time of day is real:
  // meals logged for an earlier day sit at midnight.
  readonly eatenAt: string;
  readonly foods: readonly SharedMealFood[];
  readonly hasTime: boolean;
  readonly label: SharedMealLabel;
  readonly photos: readonly { readonly id: string; readonly mediaType: string; readonly url: string }[];
  readonly sharedBy: string | null;
  // The sharer's language, for the preview image (nobody's browser asks for it).
  readonly sharerLocale: Locale;
  // The sharer's time zone, so the date and time read as they did for them. Null when unknown.
  readonly timeZone: string | null;
  readonly token: string;
  readonly totals: { readonly carbs: number; readonly fat: number; readonly kcal: number; readonly protein: number };
};

function isMidnight(at: Date, timeZone: string | null): boolean {
  if (!timeZone) {
    return false;
  }
  try {
    const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZone }).format(at);
    return time === "00:00";
  } catch {
    return false;
  }
}

function validTimeZone(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

export const loadSharedMeal = cache(async (token: string): Promise<SharedMealPage | null> => {
  if (!/^[A-Za-z0-9_-]{8,64}$/u.test(token)) {
    return null;
  }
  const share = await findShare(token);
  if (!share) {
    return null;
  }
  const view = toShareView(share);
  const photos = await sharedMealPhotos(share);
  const timeZone = validTimeZone(share.user.profile?.timezone);
  const eatenAt = share.eatenAt ?? share.createdAt;
  return {
    eatenAt: eatenAt.toISOString(),
    foods: view.items.map((item) => ({
      amount: item.amount,
      brand: item.brand,
      carbs: item.metrics?.carbohydrates ?? null,
      fat: item.metrics?.fat ?? null,
      kcal: item.metrics?.energyKcal ?? null,
      name: item.name,
      protein: item.metrics?.proteins ?? null,
      servingLabel: item.serving?.label ?? null,
      unit: item.unit,
    })),
    hasTime: share.eatenAt !== null && timeZone !== null && !isMidnight(share.eatenAt, timeZone),
    label: share.label,
    photos: photos.map((photo) => ({ id: photo.id, mediaType: photo.mediaType, url: sharedMealPhotoPath(token, photo.id) })),
    sharedBy: share.user.name?.trim() || null,
    sharerLocale: resolveLocale(share.user.profile?.locale),
    timeZone,
    token,
    totals: {
      carbs: view.totals.carbohydrates ?? 0,
      fat: view.totals.fat ?? 0,
      kcal: view.totals.energyKcal ?? 0,
      protein: view.totals.proteins ?? 0,
    },
  };
});
