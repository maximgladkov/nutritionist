import { t } from "@lingui/core/macro";
import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter, Manrope } from "next/font/google";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { AppShell } from "@/app/_components/app-shell";
import { LinguiClientProvider } from "@/app/_components/lingui-client-provider";
import { ToastHost } from "@/app/_components/toast-host";
import { auth } from "@/auth";
import { getI18nInstance } from "@/lib/i18n/app-router-i18n";
import { getDirection } from "@/lib/i18n/locales";
import { initLingui } from "@/lib/i18n/init-lingui";
import { resolveRequestLocale } from "@/lib/i18n/request-locale";
import { cn } from "@/lib/utils";
import "./globals.css";

// Btr.me type: Manrope for text, Inter for headings and numbers (as in the iOS app).
const sans = Manrope({
  variable: "--font-manrope",
  subsets: ["cyrillic", "latin"],
  display: "swap",
});

const display = Inter({
  variable: "--font-inter",
  subsets: ["cyrillic", "latin"],
  display: "swap",
});

const mono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: "variable",
  display: "swap",
});

export const viewport: Viewport = {
  colorScheme: "light",
  viewportFit: "cover",
  width: "device-width",
};

export async function generateMetadata(): Promise<Metadata> {
  const session = await auth();
  const locale = await resolveRequestLocale(session?.user?.id);
  const i18n = getI18nInstance(locale);
  const title = t(i18n)`BTR.me`;
  const description = t(i18n)`Become a better version of yourself.`;
  return {
    applicationName: title,
    title,
    description,
    openGraph: {
      description,
      siteName: title,
      title,
      type: "website",
    },
  };
}

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  const session = await auth();
  const locale = await resolveRequestLocale(session?.user?.id);
  initLingui(locale);
  const embed = (await headers()).get("x-tg-embed") === "1";
  return (
    <html
      className={cn(sans.variable, display.variable, mono.variable)}
      dir={getDirection(locale)}
      lang={locale}
      suppressHydrationWarning
    >
      <body className="bg-background text-foreground antialiased">
        <LinguiClientProvider initialLocale={locale}>
          <ToastHost />
          <AppShell email={session?.user?.email ?? undefined} embed={embed} signedIn={Boolean(session?.user?.id)}>
            {children}
          </AppShell>
        </LinguiClientProvider>
      </body>
    </html>
  );
}
