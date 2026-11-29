"use client";

import { useAppLocale } from "@/app/_components/lingui-client-provider";
import { personInitials } from "@/lib/group-invite-view";
import { isLocale, localeDisplayName, locales } from "@/lib/i18n/locales";
import type { QrPath } from "@/lib/qr-path";
import { cn } from "@/lib/utils";
import { Persons, Smartphone } from "@gravity-ui/icons";
import { Label, ListBox, Select } from "@heroui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

// The pieces the public pages behind shared links have in common (group invites, shared meals):
// the header with the logo and "Get the app", the person's avatar, the App Store link and the QR
// code for opening the page on a phone.

export function SharePageFrame({
  children,
  download,
  className,
  embed = false,
  mainClassName,
}: {
  readonly children: ReactNode;
  // On the page's outer box, e.g. room at the bottom for a bar pinned over the page.
  readonly className?: string;
  readonly download: string;
  readonly embed?: boolean;
  readonly mainClassName?: string;
}) {
  return (
    <div className={cn("bg-background text-foreground flex min-h-dvh flex-col", className)}>
      <header className="shadow-[0_1px_0_var(--separator)]">
        <div className="mx-auto flex h-14 w-full max-w-[1280px] items-center justify-between px-4 lg:h-[72px] lg:px-20">
          <img alt="Btr.me" className="block h-[26px] w-auto lg:h-[30px]" height={30} src="/logo-horizontal.png" width={105} />
          {embed ? null : (
            <a className="text-accent-soft-foreground text-sm font-bold lg:text-[15px]" href={download}>
              <Trans>Get the app</Trans>
            </a>
          )}
        </div>
      </header>
      <main
        className={cn(
          "mx-auto flex w-full max-w-[1280px] flex-1 flex-col px-4 pt-5 pb-7 lg:px-20 lg:pt-14 lg:pb-16",
          mainClassName,
        )}
      >
        {children}
      </main>
      <footer className="text-muted mx-auto flex w-full max-w-[1280px] flex-col items-center justify-between gap-3 px-4 pb-6 text-[13px] lg:flex-row lg:px-20">
        <LegalLinks />
        <ShareLocaleSelect />
      </footer>
    </div>
  );
}

// Privacy, Terms and Support, for the footers of the public pages.
export function LegalLinks() {
  const { t } = useLingui();
  return (
    <nav aria-label={t`Legal`} className="flex gap-5 font-bold">
      <a className="hover:text-foreground" href="/privacy">
        <Trans>Privacy</Trans>
      </a>
      <a className="hover:text-foreground" href="/terms">
        <Trans>Terms</Trans>
      </a>
      <a className="hover:text-foreground" href="/support">
        <Trans>Support</Trans>
      </a>
    </nav>
  );
}

export function PersonAvatar({ name, className }: { readonly className?: string; readonly name: string | null }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "font-display text-ink flex size-11 shrink-0 items-center justify-center rounded-full bg-[linear-gradient(135deg,#f0e3d0_0%,#e0c8a7_25%,#c6a16c_56%,#a9814b_100%)] text-[15px] font-extrabold lg:size-[52px] lg:text-[17px]",
        className,
      )}
    >
      {personInitials(name) || <Persons className="size-5" />}
    </span>
  );
}

// Desktop only: on a phone the page's own button opens the app.
export function AppStoreLink({ className, download }: { readonly className?: string; readonly download: string }) {
  return (
    <a
      className={cn(
        "bg-ink text-paper hidden h-12 items-center gap-2.5 self-start rounded-[14px] px-4 no-underline lg:flex",
        className,
      )}
      href={download}
    >
      <Smartphone aria-hidden="true" className="size-5" />
      <span className="flex flex-col leading-[14px]">
        <span className="text-[10px] opacity-70">
          <Trans>Get it on</Trans>
        </span>
        <b className="text-sm/[18px]">App Store</b>
      </span>
    </a>
  );
}

// There are no universal links yet, so the page can't tell whether the app is installed: the button
// only opens the app, and getting it is a separate, explicit link.
export function NoAppYet({ className, download }: { readonly className?: string; readonly download: string }) {
  return (
    <p className={cn("text-muted m-0 text-center text-[13px]/[18px] lg:hidden", className)}>
      <Trans>
        No app yet?{" "}
        <a className="text-accent-soft-foreground font-bold underline-offset-2 hover:underline" href={download}>
          Get Btr.me on the App Store
        </a>
        , then come back and tap the button again.
      </Trans>
    </p>
  );
}

export function QrCode({ className, label, qr }: { readonly className?: string; readonly label: string; readonly qr: QrPath }) {
  return (
    <svg
      aria-label={label}
      className={cn("block size-[120px] shrink-0 rounded-xl bg-white p-2", className)}
      role="img"
      shapeRendering="crispEdges"
      viewBox={`0 0 ${qr.size} ${qr.size}`}
    >
      <path d={qr.path} fill="#0d0d0d" />
    </svg>
  );
}

export function ShareLocaleSelect() {
  const { locale, setLocale } = useAppLocale();
  return (
    <Select
      className="w-36"
      selectedKey={locale}
      variant="secondary"
      onSelectionChange={(key) => {
        const next = String(key);
        if (!isLocale(next) || next === locale) {
          return;
        }
        setLocale(next);
      }}
    >
      <Label className="sr-only">
        <Trans>Language</Trans>
      </Label>
      <Select.Trigger className="w-full overflow-hidden">
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {locales.map((option) => (
            <ListBox.Item id={option} key={option} textValue={localeDisplayName(option)}>
              {localeDisplayName(option)}
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}
