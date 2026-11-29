import { t } from "@lingui/core/macro";
import { ImageResponse } from "next/og";
import sharp from "sharp";
import { MEAL_LABELS } from "@/app/_components/i18n-labels";
import { apiDeps } from "@/lib/api/deps";
import { findShare, sharedMealPhotos } from "@/lib/api/routes/meal-shares";
import { personInitials } from "@/lib/group-invite-view";
import { getI18nInstance } from "@/lib/i18n/app-router-i18n";
import { initLingui } from "@/lib/i18n/init-lingui";
import { OG_COLORS, OG_IMAGE_SIZE, ogAssets, ogStripes } from "@/lib/og-assets";
import { loadSharedMeal, type SharedMealFood, type SharedMealLabel } from "@/lib/shared-meal-page";
import type { I18n } from "@lingui/core";

// The link preview for a shared meal, drawn like the design's "Link preview image": dark, the
// logo, who shared it, the calories in big champagne-gold numbers and the macros on the left; the
// foods on a light card on the right, with up to three of the meal's photos fanned above it.

export const mealImageSize = OG_IMAGE_SIZE;
export const mealImageAlt = "A meal shared from Btr.me";

const LIGHT = "#f4f1ec";
const PROTEIN = "#e8735f";
const CARBS = "#6fa3de";
const FAT = "#3fbfa6";

// After the person's name, gender-free: "Maxim shared a breakfast".
function sharedWhat(i18n: I18n, label: SharedMealLabel): string {
  switch (label) {
    case "breakfast":
      return t(i18n)`shared a breakfast`;
    case "lunch":
      return t(i18n)`shared a lunch`;
    case "dinner":
      return t(i18n)`shared a dinner`;
    case "snack":
      return t(i18n)`shared a snack`;
    default:
      return t(i18n)`shared a meal`;
  }
}

// Fanned photo frames: [left, top, rotation] inside the 520 × 280 area, by how many there are.
const FAN: Record<number, readonly (readonly [number, number, number])[]> = {
  1: [[125, 20, -4]],
  2: [
    [40, 30, -9],
    [210, 10, 7],
  ],
  3: [
    [0, 50, -13],
    [125, 10, 0],
    [250, 44, 12],
  ],
};

async function streamBytes(body: ReadableStream<Uint8Array>): Promise<Buffer> {
  return Buffer.from(await new Response(body).arrayBuffer());
}

// Photos come off phones: several MB, often rotated only by EXIF. Satori ignores EXIF and decodes
// whatever it's given, so each is turned upright and shrunk to the frame first.
async function photoDataUrls(token: string): Promise<string[]> {
  const share = await findShare(token);
  if (!share) {
    return [];
  }
  const photos = (await sharedMealPhotos(share)).slice(0, 3);
  const urls = await Promise.all(
    photos.map(async (photo) => {
      if (!photo.mediaType.startsWith("image/")) {
        return null;
      }
      try {
        const stored = await apiDeps().blobs.read(photo.blobUrl);
        if (!stored) {
          return null;
        }
        const jpeg = await sharp(await streamBytes(stored.body))
          .rotate()
          .resize(460, 380, { fit: "cover" })
          .jpeg({ mozjpeg: true, quality: 78 })
          .toBuffer();
        return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
      } catch {
        return null;
      }
    }),
  );
  return urls.filter((url): url is string => url !== null);
}

function grams(value: number | null): string {
  if (value === null) {
    return "—";
  }
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function kcalText(value: number | null): string {
  return value === null ? "—" : String(Math.round(value));
}

// Satori has no real baseline alignment, so text of two sizes is aligned by its box bottoms and the
// smaller one lifted by the gap between their baselines. With line-height 1, a font's baseline sits
// this far above the box bottom, as a share of the font size (from each TTF's hhea ascender,
// descender and units per em): (1 - (ascender - descender) / em) / 2 - descender / em.
const BASELINE_FROM_BOTTOM = {
  Inter: (1 - (1984 + 494) / 2048) / 2 + 494 / 2048,
  Manrope: (1 - (2132 + 600) / 2000) / 2 + 600 / 2000,
} as const;

type FontSize = { readonly font: keyof typeof BASELINE_FROM_BOTTOM; readonly size: number };

function baselineLift(big: FontSize, small: FontSize): number {
  return BASELINE_FROM_BOTTOM[big.font] * big.size - BASELINE_FROM_BOTTOM[small.font] * small.size;
}

function Dot({ color, size }: { readonly color: string; readonly size: number }) {
  return <div style={{ background: color, borderRadius: 999, display: "flex", height: size, width: size }} />;
}

function FoodRow({ food, first, i18n, unit }: { readonly first: boolean; readonly food: SharedMealFood; readonly i18n: I18n; readonly unit: string }) {
  return (
    <div
      style={{
        alignItems: "center",
        borderTop: first ? "2px solid transparent" : "2px solid rgba(13,13,13,0.08)",
        display: "flex",
        gap: 14,
        height: 126,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, gap: 4, minWidth: 0 }}>
        <div style={{ display: "block", fontSize: 29, fontWeight: 800, lineClamp: 1, lineHeight: 1.25, maxWidth: 360 }}>{food.name}</div>
        <div style={{ color: "rgba(13,13,13,0.55)", display: "flex", fontSize: 21, fontWeight: 700, gap: 16 }}>
          {(
            [
              [PROTEIN, food.protein],
              [CARBS, food.carbs],
              [FAT, food.fat],
            ] as const
          ).map(([color, value]) => (
            <div key={color} style={{ alignItems: "center", display: "flex", gap: 6 }}>
              <Dot color={color} size={10} />
              {t(i18n)`${grams(value)} g`}
            </div>
          ))}
        </div>
      </div>
      <div style={{ alignItems: "flex-end", display: "flex", gap: 6, whiteSpace: "nowrap" }}>
        <span style={{ fontFamily: "Inter", fontSize: 34, lineHeight: 1 }}>{kcalText(food.kcal)}</span>
        <span
          style={{
            color: "rgba(13,13,13,0.55)",
            fontFamily: "Manrope",
            fontSize: 20,
            fontWeight: 700,
            lineHeight: 1,
            marginBottom: baselineLift({ font: "Inter", size: 34 }, { font: "Manrope", size: 20 }),
          }}
        >
          {unit}
        </span>
      </div>
    </div>
  );
}

export async function renderMealImage(token: string): Promise<ImageResponse> {
  const [meal, { fonts, logoLight }] = await Promise.all([loadSharedMeal(token), ogAssets()]);
  const locale = meal?.sharerLocale ?? "en";
  initLingui(locale);
  const i18n = getI18nInstance(locale);
  const photos = meal ? await photoDataUrls(token) : [];
  const fan = FAN[photos.length] ?? [];
  const kcalUnit = t(i18n)`kcal`;

  if (!meal) {
    return new ImageResponse(
      <div style={{ background: "#0d0d0d", color: LIGHT, display: "flex", fontFamily: "Manrope", height: "100%", position: "relative", width: "100%" }}>
        <img alt="" height={394} src={ogStripes} style={{ bottom: 0, position: "absolute", right: 0 }} width={620} />
        <div style={{ bottom: 64, display: "flex", flexDirection: "column", left: 72, position: "absolute", right: 72, top: 64 }}>
          <img alt="" height={38} src={logoLight} width={133} />
          <div style={{ color: "#e0c8a7", display: "flex", fontSize: 32, fontWeight: 700, marginTop: "auto" }}>{t(i18n)`Shared meal`}</div>
          <div style={{ display: "flex", fontFamily: "Inter", fontSize: 84, letterSpacing: -3.5, lineHeight: 1.05, marginTop: 14, maxWidth: 760 }}>
            {t(i18n)`This shared meal isn’t available any more`}
          </div>
        </div>
      </div>,
      { ...mealImageSize, fonts },
    );
  }

  const label = i18n._(MEAL_LABELS[meal.label]);
  const kcal = Math.round(meal.totals.kcal);
  const kcalSize = kcal >= 10_000 ? 104 : kcal >= 1000 ? 128 : 150;
  // The card runs off the bottom edge on purpose; this many rows stay in view.
  const fits = photos.length > 0 ? 3 : 4;
  const rows = meal.foods.length > fits ? meal.foods.slice(0, fits - 1) : meal.foods;
  const more = meal.foods.length - rows.length;
  const sharedLine = meal.sharedBy ? { name: meal.sharedBy, rest: sharedWhat(i18n, meal.label) } : null;

  return new ImageResponse(
    <div
      style={{
        backgroundImage: "radial-gradient(circle at 80% 30%, #2e2b27 0%, #161514 50%, #0d0d0d 80%)",
        color: LIGHT,
        display: "flex",
        fontFamily: "Manrope",
        height: "100%",
        position: "relative",
        width: "100%",
      }}
    >
      <img alt="" height={394} src={ogStripes} style={{ bottom: 0, position: "absolute", right: 0 }} width={620} />

      <div style={{ bottom: 64, display: "flex", flexDirection: "column", left: 72, position: "absolute", top: 64, width: 520 }}>
        <img alt="" height={38} src={logoLight} width={133} />
        <div style={{ alignItems: "center", display: "flex", gap: 14, marginTop: "auto" }}>
          <div
            style={{
              alignItems: "center",
              backgroundImage: OG_COLORS.champagne,
              borderRadius: 999,
              color: "#0d0d0d",
              display: "flex",
              fontFamily: "Inter",
              fontSize: 20,
              height: 56,
              justifyContent: "center",
              width: 56,
            }}
          >
            {personInitials(meal.sharedBy) || "B"}
          </div>
          <div style={{ display: "flex", fontSize: 28, fontWeight: 500, gap: 10, lineHeight: "34px", maxWidth: 440 }}>
            {sharedLine ? (
              <>
                <span style={{ fontWeight: 800, marginRight: 10 }}>{sharedLine.name}</span>
                <span style={{ color: "rgba(244,241,236,0.75)" }}>{sharedLine.rest}</span>
              </>
            ) : (
              <span style={{ fontWeight: 800 }}>{label}</span>
            )}
          </div>
        </div>
        <div style={{ alignItems: "flex-end", display: "flex", gap: 14, marginTop: 10 }}>
          <div
            style={{
              backgroundClip: "text",
              backgroundImage: OG_COLORS.champagne,
              color: "transparent",
              display: "flex",
              fontFamily: "Inter",
              fontSize: kcalSize,
              letterSpacing: -0.05 * kcalSize,
              lineHeight: 1,
              paddingRight: 6,
            }}
          >
            {String(kcal)}
          </div>
          <div
            style={{
              color: "#e0c8a7",
              display: "flex",
              fontFamily: "Inter",
              fontSize: 44,
              lineHeight: 1,
              marginBottom: baselineLift({ font: "Inter", size: kcalSize }, { font: "Inter", size: 44 }),
            }}
          >
            {kcalUnit}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 18 }}>
          {(
            [
              [PROTEIN, t(i18n)`${Math.round(meal.totals.protein)} g protein`],
              [CARBS, t(i18n)`${Math.round(meal.totals.carbs)} g carbs`],
              [FAT, t(i18n)`${Math.round(meal.totals.fat)} g fat`],
            ] as const
          ).map(([color, text]) => (
            <div
              key={color}
              style={{
                alignItems: "center",
                background: "rgba(244,241,236,0.1)",
                borderRadius: 999,
                display: "flex",
                fontSize: 20,
                fontWeight: 700,
                gap: 9,
                height: 46,
                padding: "0 16px",
                whiteSpace: "nowrap",
              }}
            >
              <Dot color={color} size={14} />
              {text}
            </div>
          ))}
        </div>
      </div>

      {photos.length > 0 ? (
        <div style={{ display: "flex", height: 280, left: 640, position: "absolute", top: 24, width: 520 }}>
          {photos.map((src, index) => {
            const [left, top, rotate] = fan[index] ?? [0, 0, 0];
            const middle = index === Math.floor(photos.length / 2);
            return (
              <div
                key={src.slice(-24)}
                style={{
                  background: LIGHT,
                  borderRadius: 22,
                  boxShadow: "0 18px 40px rgba(0,0,0,0.5)",
                  display: "flex",
                  height: 210,
                  left,
                  padding: 10,
                  position: "absolute",
                  top,
                  transform: `rotate(${rotate}deg)`,
                  width: 250,
                  zIndex: middle ? 4 : 1 + index,
                }}
              >
                <img alt="" height={190} src={src} style={{ borderRadius: 14, objectFit: "cover" }} width={230} />
              </div>
            );
          })}
        </div>
      ) : null}

      <div
        style={{
          background: LIGHT,
          borderRadius: 28,
          boxShadow: "0 24px 60px rgba(0,0,0,0.5)",
          color: "#0d0d0d",
          display: "flex",
          flexDirection: "column",
          padding: "10px 30px 0",
          position: "absolute",
          right: 40,
          // Always runs off the bottom edge, whatever the number of foods; its lower corners stay out
          // of frame.
          bottom: -40,
          top: photos.length > 0 ? 282 : 64,
          width: 560,
        }}
      >
        {rows.map((food, index) => (
          <FoodRow first={index === 0} food={food} i18n={i18n} key={`${food.name}-${index}`} unit={kcalUnit} />
        ))}
        {more > 0 ? (
          <div
            style={{
              alignItems: "center",
              borderTop: "2px solid rgba(13,13,13,0.08)",
              color: "rgba(13,13,13,0.55)",
              display: "flex",
              fontSize: 26,
              fontWeight: 700,
              height: 96,
            }}
          >
            {t(i18n)`+ ${more} more`}
          </div>
        ) : null}
      </div>
    </div>,
    { ...mealImageSize, fonts },
  );
}
