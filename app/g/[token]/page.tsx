import { t } from "@lingui/core/macro";
import type { Metadata } from "next";
import { GroupInviteApp } from "@/app/_components/group-invite";
import { LinguiClientProvider } from "@/app/_components/lingui-client-provider";
import { auth } from "@/auth";
import { appDownloadUrl, appGroupsLink, appInviteLink } from "@/lib/app-url";
import { loadGroupInvite } from "@/lib/group-invite-load";
import { firstName } from "@/lib/group-invite-view";
import { getI18nInstance } from "@/lib/i18n/app-router-i18n";
import { initLingui } from "@/lib/i18n/init-lingui";
import { resolveRequestLocale } from "@/lib/i18n/request-locale";
import { qrPath } from "@/lib/qr-path";
import { siteOrigin } from "@/lib/site-origin";

type Params = Promise<{ readonly token: string }>;

export async function generateMetadata({ params }: { readonly params: Params }): Promise<Metadata> {
  const { token } = await params;
  const { preview, stale } = await loadGroupInvite(token);
  const session = await auth();
  const locale = preview?.locale ?? stale?.locale ?? (await resolveRequestLocale(session?.user?.id));
  const i18n = getI18nInstance(locale);
  const origin = await siteOrigin();
  const siteName = "Btr.me";
  let title: string;
  let description: string;
  if (preview) {
    const owner = firstName(preview.ownerName);
    title = owner ? t(i18n)`${owner} invited you to ${preview.name}` : t(i18n)`Join ${preview.name} on Btr.me`;
    description =
      preview.description ||
      (preview.code
        ? t(i18n)`Open the link in Btr.me to join, or type the code ${preview.code} under Groups › Join with code.`
        : t(i18n)`Open the link in Btr.me to join.`);
  } else {
    title = stale ? stale.groupName : t(i18n)`Group invite`;
    description = t(i18n)`This invite link doesn’t work any more. Ask the group owner for a new one.`;
  }
  const url = `/g/${encodeURIComponent(token)}`;
  return {
    alternates: { canonical: url },
    description,
    metadataBase: new URL(origin),
    openGraph: { description, locale, siteName, title, type: "website", url },
    // Invite links are private: keep them out of search results.
    robots: { follow: false, index: false },
    title,
    twitter: { card: "summary_large_image", description, title },
  };
}

export default async function GroupInvitePage({
  params,
  searchParams,
}: {
  readonly params: Params;
  readonly searchParams: Promise<{ readonly embed?: string }>;
}) {
  const session = await auth();
  const requestLocale = await resolveRequestLocale(session?.user?.id);
  const { token } = await params;
  const embed = (await searchParams).embed === "tg";
  const { preview, stale } = await loadGroupInvite(token);
  const locale = preview?.locale ?? stale?.locale ?? requestLocale;
  initLingui(locale);
  const origin = await siteOrigin();
  const links = {
    app: preview ? appInviteLink(preview.token) : appGroupsLink(),
    download: appDownloadUrl(),
  };
  const qr = preview && !embed ? qrPath(`${origin}/g/${preview.token}`) : null;
  return (
    <LinguiClientProvider initialLocale={locale}>
      <GroupInviteApp
        embed={embed}
        initial={preview}
        links={links}
        qr={qr}
        signedIn={Boolean(session?.user?.id)}
        stale={stale}
        token={token}
      />
    </LinguiClientProvider>
  );
}
