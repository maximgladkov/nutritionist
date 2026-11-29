import { t } from "@lingui/core/macro";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { AgentChat } from "@/app/_components/agent-chat";
import { HomePage } from "@/app/_components/home-page";
import { auth } from "@/auth";
import { appDownloadUrl } from "@/lib/app-url";
import { getI18nInstance } from "@/lib/i18n/app-router-i18n";
import { resolveRequestLocale } from "@/lib/i18n/request-locale";
import { qrPath } from "@/lib/qr-path";

// Signed in (or inside Telegram): the web app's chat. Everyone else: the home page.
async function showsApp(): Promise<boolean> {
  if ((await headers()).get("x-tg-embed") === "1") {
    return true;
  }
  const session = await auth();
  return Boolean(session?.user?.id);
}

export async function generateMetadata(): Promise<Metadata> {
  if (await showsApp()) {
    return {};
  }
  const i18n = getI18nInstance(await resolveRequestLocale(undefined));
  const title = t(i18n)`Btr.me: eat better, one meal at a time`;
  const description = t(
    i18n,
  )`Snap a photo, scan a barcode or just say what you ate. Btr.me counts the calories and protein, and a personal coach helps you stay on track.`;
  return {
    description,
    openGraph: { description, siteName: "Btr.me", title, type: "website" },
    title,
    twitter: { card: "summary_large_image", description, title },
  };
}

export default async function Page() {
  if (await showsApp()) {
    return <AgentChat />;
  }
  const download = appDownloadUrl();
  return <HomePage download={download} qr={qrPath(download)} year={new Date().getFullYear()} />;
}
