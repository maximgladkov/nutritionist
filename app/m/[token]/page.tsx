import { t } from "@lingui/core/macro";
import type { Metadata } from "next";
import { MEAL_LABELS } from "@/app/_components/i18n-labels";
import { LinguiClientProvider } from "@/app/_components/lingui-client-provider";
import { SharedMealApp } from "@/app/_components/shared-meal";
import { auth } from "@/auth";
import { appDownloadUrl, appHomeLink, appSharedMealLink } from "@/lib/app-url";
import { getI18nInstance } from "@/lib/i18n/app-router-i18n";
import type { Locale } from "@/lib/i18n/locales";
import { initLingui } from "@/lib/i18n/init-lingui";
import { resolveRequestLocale } from "@/lib/i18n/request-locale";
import { qrPath } from "@/lib/qr-path";
import { loadSharedMeal, type SharedMealPage } from "@/lib/shared-meal-page";
import { siteOrigin } from "@/lib/site-origin";

type Params = Promise<{ readonly token: string }>;

// "Breakfast · 532 kcal" and the foods, for chat link previews. The name goes first and on its own
// ("Maxim: …"), so no language has to inflect it.
function previewText(meal: SharedMealPage, locale: Locale) {
  const i18n = getI18nInstance(locale);
  const label = i18n._(MEAL_LABELS[meal.label]);
  const kcal = Math.round(meal.totals.kcal);
  const protein = Math.round(meal.totals.protein);
  const summary = t(i18n)`${label} · ${kcal} kcal`;
  const title = meal.sharedBy ? `${meal.sharedBy}: ${summary}` : summary;
  const names = meal.foods.slice(0, 4).map((food) => food.name);
  const foods = new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
  const more = meal.foods.length - names.length;
  const list = more > 0 ? t(i18n)`${foods} and ${more} more` : foods;
  const description = t(i18n)`${list}. ${protein} g protein. Shared from Btr.me.`;
  return { description, title };
}

export async function generateMetadata({ params }: { readonly params: Params }): Promise<Metadata> {
  const { token } = await params;
  const meal = await loadSharedMeal(token);
  const session = await auth();
  // Link previews are fetched without anyone's language, so they read in the sharer's.
  const locale = meal?.sharerLocale ?? (await resolveRequestLocale(session?.user?.id));
  const i18n = getI18nInstance(locale);
  const origin = await siteOrigin();
  const text = meal
    ? previewText(meal, locale)
    : { description: t(i18n)`This shared meal isn’t available any more.`, title: t(i18n)`Shared meal` };
  const url = `/m/${encodeURIComponent(token)}`;
  return {
    alternates: { canonical: url },
    description: text.description,
    metadataBase: new URL(origin),
    openGraph: { description: text.description, locale, siteName: "Btr.me", title: text.title, type: "website", url },
    // Shared meals are personal: keep them out of search results.
    robots: { follow: false, index: false },
    title: text.title,
    twitter: { card: "summary_large_image", description: text.description, title: text.title },
  };
}

export default async function SharedMealRoute({ params }: { readonly params: Params }) {
  const session = await auth();
  const { token } = await params;
  const meal = await loadSharedMeal(token);
  // The page is for whoever opened the link, so it reads in their language.
  const locale = await resolveRequestLocale(session?.user?.id);
  initLingui(locale);
  const origin = await siteOrigin();
  const links = {
    app: meal ? appSharedMealLink(meal.token) : appHomeLink(),
    download: appDownloadUrl(),
  };
  const qr = meal ? qrPath(`${origin}/m/${meal.token}`) : null;
  return (
    <LinguiClientProvider initialLocale={locale}>
      <SharedMealApp links={links} meal={meal} qr={qr} />
    </LinguiClientProvider>
  );
}
