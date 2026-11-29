"use client";

import { BrandStripes } from "@/app/_components/brand-stripes";
import { MEAL_LABELS } from "@/app/_components/i18n-labels";
import { formatGrams, formatKcal } from "@/app/_components/nutrition-format";
import { AppStoreLink, NoAppYet, PersonAvatar, QrCode, SharePageFrame } from "@/app/_components/share-chrome";
import type { QrPath } from "@/lib/qr-path";
import type { SharedMealFood, SharedMealLabel, SharedMealPage } from "@/lib/shared-meal-page";
import { cn } from "@/lib/utils";
import { Camera, Clock, Cup } from "@gravity-ui/icons";
import { buttonVariants } from "@heroui/react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useState, type ReactNode } from "react";

export type SharedMealLinks = {
  // Opens this meal in the app, where its foods can be added to your own diary.
  readonly app: string;
  // Where to get the app.
  readonly download: string;
};

const MEAL_ART: Partial<Record<SharedMealLabel, string>> = {
  breakfast: "/meal-art/breakfast.png",
  dinner: "/meal-art/dinner.png",
  lunch: "/meal-art/lunch.png",
  snack: "/meal-art/snacks.png",
};

const MACROS = [
  { color: "var(--goal-protein)", key: "protein" },
  { color: "var(--goal-carbs)", key: "carbs" },
  { color: "var(--goal-fat)", key: "fat" },
] as const;

function useMealTime(meal: SharedMealPage) {
  const { i18n } = useLingui();
  const at = new Date(meal.eatenAt);
  const zone = meal.timeZone ?? undefined;
  const date = new Intl.DateTimeFormat(i18n.locale, { day: "numeric", month: "short", timeZone: zone, weekday: "short" }).format(at);
  const time = meal.hasTime
    ? new Intl.DateTimeFormat(i18n.locale, { hour: "numeric", minute: "2-digit", timeZone: zone }).format(at)
    : null;
  return { date, time };
}

export function SharedMealApp({
  links,
  meal,
  qr,
}: {
  readonly links: SharedMealLinks;
  readonly meal: SharedMealPage | null;
  readonly qr: QrPath | null;
}) {
  if (!meal) {
    return <MissingMeal links={links} />;
  }
  return (
    <SharePageFrame download={links.download} mainClassName="pb-44 lg:pb-16 lg:pt-10">
      {/* Desktop: the meal and its foods on the left; who shared it, photos and the QR code on the
          right. On a phone the two columns melt into one list, in the design's order. */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,620px)_minmax(0,1fr)] lg:items-start lg:gap-14">
        <div className="flex min-w-0 flex-col gap-6 max-lg:contents">
          <div className="max-lg:order-2">
            <MealCard meal={meal} />
          </div>
          <div className="max-lg:order-4">
            <Foods foods={meal.foods} />
          </div>
          <div className="max-lg:order-5">
            <LogLikeThis />
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-6 max-lg:contents">
          <div className="max-lg:order-1">
            <SharedBy meal={meal} />
          </div>
          <Photos className="max-lg:order-3 lg:hidden" meal={meal} />
          <DesktopPhotos meal={meal} />
          {qr ? <OpenOnPhone download={links.download} qr={qr} /> : null}
        </div>
      </div>
      <MobileActions links={links} />
    </SharePageFrame>
  );
}

function SharedBy({ meal }: { readonly meal: SharedMealPage }) {
  const { t } = useLingui();
  const { date } = useMealTime(meal);
  const name = meal.sharedBy;
  return (
    <section aria-label={t`Shared by`} className="flex items-center gap-3 lg:gap-3.5">
      <PersonAvatar name={name} />
      <span className="flex min-w-0 flex-col">
        <span className="text-base/[22px] lg:text-[17px]/6">
          <SharedLine label={meal.label} name={name} />
        </span>
        <span className="text-muted text-[13px] lg:text-sm">{date}</span>
      </span>
    </section>
  );
}

// "Maxim shared a breakfast": no pronoun, so nobody's gender is guessed.
function SharedLine({ label, name }: { readonly label: SharedMealLabel; readonly name: string | null }) {
  if (!name) {
    switch (label) {
      case "breakfast":
        return <Trans>Someone shared a breakfast with you</Trans>;
      case "lunch":
        return <Trans>Someone shared a lunch with you</Trans>;
      case "dinner":
        return <Trans>Someone shared a dinner with you</Trans>;
      case "snack":
        return <Trans>Someone shared a snack with you</Trans>;
      default:
        return <Trans>Someone shared a meal with you</Trans>;
    }
  }
  switch (label) {
    case "breakfast":
      return (
        <Trans>
          <b>{name}</b> shared a breakfast with you
        </Trans>
      );
    case "lunch":
      return (
        <Trans>
          <b>{name}</b> shared a lunch with you
        </Trans>
      );
    case "dinner":
      return (
        <Trans>
          <b>{name}</b> shared a dinner with you
        </Trans>
      );
    case "snack":
      return (
        <Trans>
          <b>{name}</b> shared a snack with you
        </Trans>
      );
    default:
      return (
        <Trans>
          <b>{name}</b> shared a meal with you
        </Trans>
      );
  }
}

function MealCard({ meal }: { readonly meal: SharedMealPage }) {
  const { i18n, t } = useLingui();
  const { date, time } = useMealTime(meal);
  const label = i18n._(MEAL_LABELS[meal.label]);
  const kcal = formatKcal(meal.totals.kcal);
  const art = MEAL_ART[meal.label];
  const count = <Plural one="# food" other="# foods" value={meal.foods.length} />;
  return (
    <section
      aria-label={t`${label}, ${kcal} kcal`}
      className="bg-ink relative flex flex-col gap-3 overflow-hidden rounded-3xl p-[18px] text-[#f4f1ec] shadow-[0_2px_4px_rgba(13,13,13,0.12),0_12px_24px_-8px_rgba(13,13,13,0.35)] lg:gap-4 lg:rounded-[28px] lg:px-7 lg:py-6"
    >
      <BrandStripes className="absolute top-0 right-0 h-full w-[60%] lg:w-[55%]" />
      <div className="relative flex items-center gap-3 lg:gap-5">
        <span
          aria-hidden="true"
          className="bg-gold-100 text-ink flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl lg:size-16 lg:rounded-[20px]"
        >
          {art ? <img alt="" className="size-11 object-contain lg:size-14" src={art} /> : <Cup className="size-6 lg:size-7" />}
        </span>
        <span className="flex min-w-0 flex-col">
          <b className="font-display text-xl/6 tracking-[-0.02em] lg:text-2xl/7">{label}</b>
          <span className="text-[13px] text-[#f4f1ec]/65 lg:text-sm">
            <span className="hidden lg:inline">{date} · </span>
            {time ? <>{time} · </> : null}
            {count}
          </span>
        </span>
      </div>
      <div className="relative flex items-baseline gap-2">
        <b className="font-display text-5xl/[50px] font-extrabold tracking-[-0.04em] lg:text-6xl/[60px]">{kcal}</b>
        <span className="text-base font-bold text-[#f4f1ec]/70">
          <Trans>kcal</Trans>
        </span>
      </div>
      <div className="relative flex flex-wrap gap-1.5 lg:gap-2">
        <MacroChip color={MACROS[0].color}>
          <Trans>{Math.round(meal.totals.protein)} g protein</Trans>
        </MacroChip>
        <MacroChip color={MACROS[1].color}>
          <Trans>{Math.round(meal.totals.carbs)} g carbs</Trans>
        </MacroChip>
        <MacroChip color={MACROS[2].color}>
          <Trans>{Math.round(meal.totals.fat)} g fat</Trans>
        </MacroChip>
      </div>
    </section>
  );
}

function MacroChip({ children, color }: { readonly children: ReactNode; readonly color: string }) {
  return (
    <span className="bg-ink/70 flex h-7 items-center gap-[5px] rounded-full border border-[#f4f1ec]/14 px-[9px] text-[13px] font-bold whitespace-nowrap lg:h-[30px] lg:gap-1.5 lg:px-[11px] lg:text-sm">
      <span aria-hidden="true" className="size-2 rounded-full" style={{ background: color }} />
      {children}
    </span>
  );
}

function Photos({ className, meal }: { readonly className?: string; readonly meal: SharedMealPage }) {
  const { t } = useLingui();
  const total = meal.photos.length;
  if (total === 0) {
    return null;
  }
  return (
    <section
      aria-label={total === 1 ? t`1 photo` : t`${total} photos, swipe to see all`}
      className={cn("-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 [scrollbar-width:none]", className)}
    >
      {meal.photos.map((photo, index) => {
        const position = index + 1;
        return (
          <figure
            className={cn(
              "bg-surface-secondary relative m-0 h-[220px] shrink-0 snap-start overflow-hidden rounded-[20px]",
              total === 1 ? "w-full" : index === 0 ? "w-[260px]" : "w-[170px]",
            )}
            key={photo.id}
          >
            <img alt={t`Photo ${position} of ${total}`} className="size-full object-cover" loading={index > 1 ? "lazy" : "eager"} src={photo.url} />
            {total > 1 ? (
              <span className="bg-ink/60 absolute right-2.5 bottom-2.5 flex h-6 items-center rounded-full px-[9px] text-xs font-bold text-[#f4f1ec]">
                {position} / {total}
              </span>
            ) : null}
          </figure>
        );
      })}
    </section>
  );
}

function DesktopPhotos({ meal }: { readonly meal: SharedMealPage }) {
  const { t } = useLingui();
  const [current, setCurrent] = useState(0);
  const total = meal.photos.length;
  if (total === 0) {
    return null;
  }
  const shown = meal.photos[Math.min(current, total - 1)];
  const position = Math.min(current, total - 1) + 1;
  return (
    <section aria-label={total === 1 ? t`1 photo` : t`${total} photos`} className="hidden flex-col gap-2.5 lg:flex">
      <figure className="bg-surface-secondary relative m-0 h-[300px] overflow-hidden rounded-3xl">
        <img alt={t`Photo ${position} of ${total}`} className="size-full object-cover" src={shown?.url} />
        {total > 1 ? (
          <span className="bg-ink/60 absolute right-4 bottom-4 flex h-7 items-center rounded-full px-[11px] text-[13px] font-bold text-[#f4f1ec]">
            {position} / {total}
          </span>
        ) : null}
      </figure>
      {total > 1 ? (
        <div className="flex flex-wrap gap-2.5">
          {meal.photos.map((photo, index) => {
            const number = index + 1;
            return (
              <button
                aria-current={index === current ? "true" : undefined}
                aria-label={t`Show photo ${number} of ${total}`}
                className={cn(
                  "bg-surface-secondary h-[72px] w-24 cursor-pointer overflow-hidden rounded-[14px] border-0 p-0 outline-offset-2 focus-visible:outline-2",
                  index === current && "ring-gold-500 ring-[3px]",
                )}
                key={photo.id}
                onClick={() => setCurrent(index)}
                type="button"
              >
                <img alt="" className="size-full object-cover" loading="lazy" src={photo.url} />
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

function foodAmount(food: SharedMealFood, t: ReturnType<typeof useLingui>["t"]): string {
  const amount = formatGrams(food.amount);
  if (food.unit === "g") {
    return t`${amount} g`;
  }
  if (food.unit === "ml") {
    return t`${amount} ml`;
  }
  const serving = food.servingLabel;
  return serving ? `${amount} × ${serving}` : t`${amount} servings`;
}

function Foods({ foods }: { readonly foods: readonly SharedMealFood[] }) {
  const { t } = useLingui();
  return (
    <section aria-labelledby="shared-meal-foods" className="mt-2 flex flex-col gap-2.5 lg:mt-0 lg:gap-3">
      <h2 className="font-display m-0 text-lg/6 font-bold lg:text-xl/[26px]" id="shared-meal-foods">
        <Trans>What’s in it</Trans>
      </h2>
      <ul className="bg-surface shadow-surface m-0 list-none rounded-[20px] px-4 py-0.5 lg:px-5">
        {foods.map((food, index) => (
          <li
            className={cn("flex items-center gap-2.5 py-3 lg:gap-3 lg:py-3.5", index > 0 && "border-separator border-t")}
            key={`${food.name}-${index}`}
          >
            <span className="flex min-w-0 grow flex-col gap-[3px]">
              <span className="truncate text-[15px]/5 font-semibold lg:text-base/[22px] lg:whitespace-normal">
                {food.name}
                {food.brand ? <span className="text-muted hidden text-sm font-normal lg:inline"> · {food.brand}</span> : null}
              </span>
              <span className="text-muted text-xs/4 lg:hidden">{[food.brand, foodAmount(food, t)].filter(Boolean).join(" · ")}</span>
              <span className="text-muted flex flex-wrap gap-x-2.5 text-xs whitespace-nowrap lg:gap-x-3.5 lg:text-[13px]">
                <span className="hidden lg:inline">{foodAmount(food, t)}</span>
                {food.protein !== null || food.carbs !== null || food.fat !== null ? (
                  <>
                    <FoodMacro color={MACROS[0].color} label={t`Protein`} value={food.protein} />
                    <FoodMacro color={MACROS[1].color} label={t`Carbs`} value={food.carbs} />
                    <FoodMacro color={MACROS[2].color} label={t`Fat`} value={food.fat} />
                  </>
                ) : null}
              </span>
            </span>
            <span className="flex shrink-0 flex-col items-end">
              <b className="font-display text-[17px]/5 lg:text-[19px]/[22px]">{formatKcal(food.kcal)}</b>
              <span className="text-muted text-[11px] lg:text-xs">
                <Trans>kcal</Trans>
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function FoodMacro({ color, label, value }: { readonly color: string; readonly label: string; readonly value: number | null }) {
  const amount = formatGrams(value);
  return (
    <span className="flex items-center gap-1">
      <span aria-hidden="true" className="size-[7px] rounded-full lg:size-2" style={{ background: color }} />
      <span className="sr-only">{label} </span>
      <Trans>{amount} g</Trans>
    </span>
  );
}

function LogLikeThis() {
  return (
    <section className="bg-surface-secondary mt-2 flex items-center gap-3 rounded-[20px] p-4 lg:hidden">
      <span aria-hidden="true" className="bg-gold-100 text-gold-700 flex size-11 shrink-0 items-center justify-center rounded-[14px]">
        <Camera className="size-[22px]" />
      </span>
      <span className="flex flex-col gap-0.5">
        <b className="text-[15px]/5">
          <Trans>Log meals like this in seconds</Trans>
        </b>
        <span className="text-muted text-[13px]/[18px]">
          <Trans>Snap a photo, scan a barcode or just say what you ate.</Trans>
        </span>
      </span>
    </section>
  );
}

function OpenOnPhone({ download, qr }: { readonly download: string; readonly qr: QrPath }) {
  const { t } = useLingui();
  return (
    <section aria-labelledby="shared-meal-open" className="bg-surface shadow-surface hidden flex-col gap-4 rounded-3xl p-5 lg:flex">
      <div className="flex items-center gap-5">
        <QrCode className="size-[132px]" label={t`QR code that opens this meal on your phone`} qr={qr} />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="font-display m-0 text-lg/6 font-bold" id="shared-meal-open">
            <Trans>Open it in the app</Trans>
          </h2>
          <p className="text-muted m-0 text-sm/5">
            <Trans>Scan with your iPhone camera to add these foods to your own diary. No Btr.me yet? Get it from the App Store, then scan again.</Trans>
          </p>
        </div>
      </div>
      <AppStoreLink download={download} />
    </section>
  );
}

function MobileActions({ links }: { readonly links: SharedMealLinks }) {
  return (
    <div className="bg-background fixed inset-x-0 bottom-0 z-10 flex flex-col gap-2 px-4 pt-3.5 pb-[max(28px,env(safe-area-inset-bottom))] shadow-[0_-1px_0_var(--separator),0_-12px_24px_-12px_rgba(13,13,13,0.18)] lg:hidden">
      <a className={cn(buttonVariants({ fullWidth: true, size: "lg" }), "h-auto min-h-[52px] py-3 text-center text-[15px] whitespace-normal")} href={links.app}>
        <Trans>Open in Btr.me</Trans>
      </a>
      <NoAppYet download={links.download} />
    </div>
  );
}

function MissingMeal({ links }: { readonly links: SharedMealLinks }) {
  return (
    <SharePageFrame download={links.download}>
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-4">
        <section className="bg-surface-secondary flex items-start gap-3 rounded-[18px] p-3.5" role="status">
          <span aria-hidden="true" className="bg-surface text-muted flex size-9 shrink-0 items-center justify-center rounded-xl">
            <Clock className="size-[18px]" />
          </span>
          <span className="flex flex-col gap-0.5">
            <b className="text-[15px]">
              <Trans>This shared meal isn’t available</Trans>
            </b>
            <span className="text-muted text-[13px]/[18px]">
              <Trans>It may have been removed, or the link is incomplete. Ask whoever sent it for a new link.</Trans>
            </span>
          </span>
        </section>
        <a className={cn(buttonVariants({ fullWidth: true, size: "lg" }), "h-auto min-h-[52px] py-3 text-[15px] lg:hidden")} href={links.app}>
          <Trans>Open Btr.me</Trans>
        </a>
        <NoAppYet download={links.download} />
        <AppStoreLink download={links.download} />
      </div>
    </SharePageFrame>
  );
}
