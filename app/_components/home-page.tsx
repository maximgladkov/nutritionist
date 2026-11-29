"use client";

import { BrandStripes } from "@/app/_components/brand-stripes";
import { QrCode, ShareLocaleSelect } from "@/app/_components/share-chrome";
import type { QrPath } from "@/lib/qr-path";
import { cn } from "@/lib/utils";
import { ArrowRight, Check, Plus, Smartphone } from "@gravity-ui/icons";
import { buttonVariants } from "@heroui/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, type ReactNode } from "react";

// btr.me for visitors who aren't signed in: what the app does, a short video of it in use, and
// where to get it. Signed-in people get the web app at the same address.

const FEATURES: readonly { readonly art: string; readonly body: MessageDescriptor; readonly title: MessageDescriptor }[] = [
  {
    art: "/home/activity.webp",
    body: msg`Take a photo, scan a barcode, type or say what you ate. Btr.me finds the food and the portion.`,
    title: msg`Log in seconds`,
  },
  {
    art: "/home/about.webp",
    body: msg`Ask anything about food and training, by text, voice note or a live talk.`,
    title: msg`A personal coach`,
  },
  {
    art: "/home/weight.webp",
    body: msg`See how far you have come, week by week, in calories, macros and weight.`,
    title: msg`Progress that motivates`,
  },
  {
    art: "/home/pace.webp",
    body: msg`Calories and protein worked out from your goal and pace, and adjusted as you go.`,
    title: msg`Goals you can keep`,
  },
  {
    art: "/home/region.webp",
    body: msg`Local brands and supermarket products, in your units and your language.`,
    title: msg`Foods from where you live`,
  },
  {
    art: "/home/language.webp",
    body: msg`Join a group with friends or a coach, cheer each other on and share meals.`,
    title: msg`Better together`,
  },
];

export function HomePage({ download, qr, year }: { readonly download: string; readonly qr: QrPath; readonly year: number }) {
  const { i18n } = useLingui();
  return (
    <div className="bg-background text-foreground min-h-dvh overflow-x-clip">
      <header className="mx-auto flex h-16 w-full max-w-[1440px] items-center justify-between px-4 lg:h-[84px] lg:px-24">
        <img alt="Btr.me" className="block h-[26px] w-auto lg:h-[30px]" height={30} src="/logo-horizontal.png" width={105} />
        <nav aria-label={i18n._(msg`Main`)} className="flex items-center gap-5 text-sm font-bold lg:gap-8 lg:text-[15px]">
          <a className="text-muted hover:text-foreground hidden lg:inline" href="#features">
            <Trans>Features</Trans>
          </a>
          <a className="text-muted hover:text-foreground hidden lg:inline" href="#coaches">
            <Trans>For coaches</Trans>
          </a>
          <a className="text-muted hover:text-foreground" href="/login">
            <Trans>Sign in</Trans>
          </a>
          <a
            className="text-accent-soft-foreground lg:text-foreground lg:flex lg:h-10 lg:items-center lg:rounded-xl lg:px-4 lg:shadow-[inset_0_0_0_1.5px_oklch(61.07%_0.0176_73.55)]"
            href="#get"
          >
            <Trans>Get the app</Trans>
          </a>
        </nav>
      </header>

      <main>
        <section
          aria-labelledby="home-title"
          className="mx-auto flex w-full max-w-[1440px] flex-col items-center gap-10 px-4 pt-5 pb-5 lg:flex-row lg:gap-16 lg:px-24 lg:pt-10 lg:pb-10"
        >
          <div className="flex flex-1 flex-col items-center gap-[22px] text-center lg:items-start lg:text-left">
            <span className="bg-gold-100 text-gold-700 inline-flex h-[30px] items-center gap-2 rounded-full px-3 text-[13px] font-extrabold">
              <span aria-hidden="true" className="bg-gold-500 size-1.5 rounded-full" />
              <Trans>Food diary, coach and progress in one app</Trans>
            </span>
            <h1
              className="font-display m-0 max-w-[620px] text-[44px]/[1.02] font-extrabold tracking-[-0.045em] text-balance lg:text-[76px]/[1.02]"
              id="home-title"
            >
              <Trans>Eat better, one meal at a time.</Trans>
            </h1>
            <p className="text-muted m-0 max-w-[520px] text-base/[1.5] text-pretty lg:text-[19px]/[1.5]">
              <Trans>
                Snap a photo, scan a barcode or just say what you ate. Btr.me counts the calories and protein, and a
                personal coach helps you stay on track.
              </Trans>
            </p>
            <div className="flex w-full flex-col items-center gap-3 lg:w-auto lg:flex-row" id="get">
              <a className={cn(buttonVariants({ fullWidth: true, size: "lg" }), "h-[54px] text-[15px] lg:hidden")} href={download}>
                <Trans>Get Btr.me, it’s free</Trans>
              </a>
              <AppStoreBadge download={download} />
              <span className="bg-surface shadow-surface hidden items-center gap-3.5 rounded-[18px] py-2 pr-4 pl-2 lg:flex">
                <QrCode className="size-[104px] rounded-xl p-2" label={i18n._(msg`QR code to get the app`)} qr={qr} />
                <span className="text-muted text-sm/[18px] font-bold">
                  <Trans>
                    Scan with
                    <br />
                    your phone
                  </Trans>
                </span>
              </span>
            </div>
            <span className="text-muted text-[13px]">
              <Trans>Free to start · Plus $7.99 a month · Works with Apple Health</Trans>
            </span>
          </div>
          <PhoneVideo />
        </section>

        <section
          aria-labelledby="home-features"
          className="mx-auto flex w-full max-w-[1440px] scroll-mt-6 flex-col gap-7 px-4 pt-16 lg:px-24 lg:pt-28"
          id="features"
        >
          <div className="flex flex-col items-center gap-2 text-center lg:items-start lg:text-left">
            <span className="text-gold-700 text-[13px] font-extrabold tracking-[0.08em] uppercase">
              <Trans>What it does</Trans>
            </span>
            <h2 className="font-display m-0 text-[30px]/[1.08] font-extrabold tracking-[-0.035em] text-balance lg:text-[44px]/[1.08]" id="home-features">
              <Trans>Everything you need, nothing you don’t</Trans>
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {FEATURES.map((feature) => (
              <article
                className="bg-surface shadow-surface flex items-center gap-4 rounded-3xl p-5 lg:flex-col lg:items-start"
                key={feature.art}
              >
                <img alt="" className="block size-[88px] shrink-0 lg:size-[132px]" height={132} loading="lazy" src={feature.art} width={132} />
                <span className="flex flex-col gap-1.5">
                  <b className="font-display text-xl/6 tracking-[-0.02em]">{i18n._(feature.title)}</b>
                  <span className="text-muted text-[15px]/[22px]">{i18n._(feature.body)}</span>
                </span>
              </article>
            ))}
          </div>
        </section>

        <section aria-labelledby="home-coaches" className="mx-auto w-full max-w-[1440px] scroll-mt-6 px-4 pt-16 lg:px-24 lg:pt-28" id="coaches">
          <div className="bg-ink relative overflow-hidden rounded-[32px] p-6 text-[#f4f1ec] lg:p-14">
            <BrandStripes className="absolute right-0 bottom-0 h-full w-[220px] lg:w-[520px]" />
            <div className="relative flex max-w-[560px] flex-col gap-3.5">
              <span className="text-[13px] font-extrabold tracking-[0.08em] text-[#e0c8a7] uppercase">
                <Trans>For coaches</Trans>
              </span>
              <h2 className="font-display m-0 text-[30px]/[1.08] font-extrabold tracking-[-0.035em] text-balance lg:text-[44px]/[1.08]" id="home-coaches">
                <Trans>Coach your clients where they already log</Trans>
              </h2>
              <ul className="m-0 flex list-none flex-col gap-2.5 p-0 text-base/[22px]">
                <CoachPoint>
                  <Trans>Review each client’s day, react and comment on meals</Trans>
                </CoachPoint>
                <CoachPoint>
                  <Trans>Groups for your clients, with notices and invite links</Trans>
                </CoachPoint>
                <CoachPoint>
                  <Trans>Pro plans for 10, 30 or 100 clients, from $29.99 a month</Trans>
                </CoachPoint>
              </ul>
              <a
                className="mt-1.5 flex h-[46px] items-center gap-2 self-start rounded-xl px-[18px] text-[15px] font-extrabold shadow-[inset_0_0_0_1.5px_rgba(244,241,236,0.4)] hover:bg-white/5"
                href="#get"
              >
                <Trans>Get the app to start a group</Trans>
                <ArrowRight aria-hidden="true" className="size-4" />
              </a>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="home-ready"
          className="mx-auto flex w-full max-w-[1440px] flex-col items-center gap-[18px] px-4 pt-16 pb-24 text-center lg:px-24 lg:pt-28 lg:pb-32"
        >
          <img alt="" className="block size-40" height={160} loading="lazy" src="/home/pace.webp" width={160} />
          <h2 className="font-display m-0 text-[30px]/[1.08] font-extrabold tracking-[-0.035em] lg:text-[44px]/[1.08]" id="home-ready">
            <Trans>Ready when you are</Trans>
          </h2>
          <p className="text-muted m-0 max-w-[440px] text-base/6">
            <Trans>Set up in under two minutes. Btr.me works out your calories and protein from your goal.</Trans>
          </p>
          <AppStoreBadge className="flex" download={download} />
        </section>
      </main>

      <footer className="border-separator border-t">
        <div className="text-muted mx-auto flex w-full max-w-[1440px] flex-col items-center justify-between gap-3 px-4 pt-5 pb-6 text-[13px] lg:flex-row lg:px-24">
          <span>© {year} Btr.me</span>
          <nav aria-label={i18n._(msg`Legal`)} className="flex gap-5 font-bold">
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
          <ShareLocaleSelect />
        </div>
      </footer>
    </div>
  );
}

function CoachPoint({ children }: { readonly children: ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <Check aria-hidden="true" className="mt-0.5 size-[18px] shrink-0 text-[#e0c8a7]" />
      {children}
    </li>
  );
}

function AppStoreBadge({ className, download }: { readonly className?: string; readonly download: string }) {
  return (
    <a
      className={cn("bg-ink text-paper hidden h-[52px] items-center gap-2.5 rounded-[14px] px-[18px] whitespace-nowrap no-underline lg:inline-flex", className)}
      href={download}
    >
      <Smartphone aria-hidden="true" className="size-[22px]" />
      <span className="flex flex-col text-left leading-[14px]">
        <span className="text-[10px] opacity-70">
          <Trans>Get it on</Trans>
        </span>
        <b className="text-[15px]/[19px]">App Store</b>
      </span>
    </a>
  );
}

// The app in use, playing on its own in a phone frame: muted, looping and inline, so browsers allow
// it to autoplay. With reduced motion asked for, it holds on its first frame.
function PhoneVideo() {
  const { i18n } = useLingui();
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element) {
      return;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      if (reduce.matches) {
        element.pause();
        element.currentTime = 0;
      } else {
        void element.play().catch(() => undefined);
      }
    };
    apply();
    reduce.addEventListener("change", apply);
    return () => reduce.removeEventListener("change", apply);
  }, []);
  return (
    <div className="relative h-[574px] w-[280px] shrink-0 lg:h-[697px] lg:w-[340px]">
      <div aria-hidden="true" className="bg-gold-100 absolute top-1/2 left-1/2 size-[360px] -translate-1/2 rounded-full lg:size-[520px]" />
      <BrandStripes className="absolute -right-[70px] bottom-10 h-[190px] w-[300px] opacity-80 lg:-right-40 lg:h-[292px] lg:w-[460px]" />
      <figure
        aria-label={i18n._(msg`Video: Btr.me in use, adding a lunch in two taps and looking at the week’s progress`)}
        className="bg-ink absolute inset-0 m-0 box-border rounded-[44px] p-2.5 shadow-[0_40px_80px_-20px_rgba(13,13,13,0.45)] lg:rounded-[52px] lg:p-3"
        role="img"
      >
        <div className="bg-background relative size-full overflow-hidden rounded-[34px] lg:rounded-[40px]">
          <video
            aria-hidden="true"
            autoPlay
            className="block size-full object-cover object-top"
            disablePictureInPicture
            loop
            muted
            playsInline
            poster="/home/btrme-app-poster.jpg"
            preload="auto"
            ref={video}
          >
            <source src="/home/btrme-app.mp4" type="video/mp4" />
          </video>
        </div>
      </figure>
      <div className="bg-surface absolute top-[90px] -left-3 flex items-center gap-2.5 rounded-2xl px-3.5 py-2.5 shadow-[0_2px_4px_rgba(13,13,13,0.08),0_16px_40px_rgba(13,13,13,0.12)] lg:top-[120px] lg:-left-[120px]">
        <span aria-hidden="true" className="bg-gold-100 text-gold-700 flex size-[34px] items-center justify-center rounded-[10px]">
          <Plus className="size-[18px]" />
        </span>
        <span className="flex flex-col text-left">
          <b className="text-sm">
            <Trans>Lunch · 466 kcal</Trans>
          </b>
          <span className="text-muted text-xs">
            <Trans>Added in two taps</Trans>
          </span>
        </span>
      </div>
      <div className="bg-ink absolute -right-2.5 bottom-[70px] flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-[13px] font-extrabold text-[#f4f1ec] shadow-[0_2px_4px_rgba(13,13,13,0.08),0_16px_40px_rgba(13,13,13,0.12)] lg:-right-[90px] lg:bottom-[110px]">
        <span aria-hidden="true" className="size-2 rounded-full bg-[#e8735f]" />
        <Trans>130 g protein</Trans>
        <span aria-hidden="true" className="opacity-50">
          ·
        </span>
        <span className="text-[#e0c8a7]">
          <Trans>7-day streak</Trans>
        </span>
      </div>
    </div>
  );
}
