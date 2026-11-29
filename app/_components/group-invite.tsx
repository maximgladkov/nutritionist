"use client";

import { BrandStripes } from "@/app/_components/brand-stripes";
import { useAppLocale } from "@/app/_components/lingui-client-provider";
import { bootTelegramWebApp } from "@/app/_components/telegram-webapp-client";
import { getInviteMembershipAction, joinGroupAction } from "@/app/actions/groups";
import type { GroupInvitePreview, GroupShareKind, StaleGroupInvite } from "@/lib/groups";
import { firstName, personInitials, splitInviteCode } from "@/lib/group-invite-view";
import { isLocale, localeDisplayName, locales } from "@/lib/i18n/locales";
import { cn } from "@/lib/utils";
import { ArrowRight, CircleCheckFill, Clock, Copy, Persons, Smartphone } from "@gravity-ui/icons";
import { Button, buttonVariants, Label, ListBox, Select } from "@heroui/react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export type InviteQr = { readonly path: string; readonly size: number };

export type GroupInviteLinks = {
  // Opens the app on this invite (or on Groups when the invite is gone).
  readonly app: string;
  // Where to get the app.
  readonly download: string;
};

const SHARE_LABELS: Record<GroupShareKind, MessageDescriptor> = {
  activity: msg`activity`,
  meals: msg`meals`,
  photos: msg`meal photos`,
  summary: msg`daily summary`,
  weight: msg`weight`,
};

// How long to wait for the app to take over before sending people to the App Store instead.
const APP_OPEN_TIMEOUT_MS = 1600;

function openAppOrStore(links: GroupInviteLinks) {
  let left = false;
  const onHide = () => {
    if (document.visibilityState === "hidden") {
      left = true;
    }
  };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onHide);
  window.location.href = links.app;
  window.setTimeout(() => {
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", onHide);
    if (!left && document.visibilityState === "visible") {
      window.location.href = links.download;
    }
  }, APP_OPEN_TIMEOUT_MS);
}

export function GroupInviteApp({
  embed,
  initial,
  links,
  qr,
  signedIn,
  stale,
  token,
}: {
  readonly embed: boolean;
  readonly initial: GroupInvitePreview | null;
  readonly links: GroupInviteLinks;
  readonly qr: InviteQr | null;
  readonly signedIn: boolean;
  readonly stale: StaleGroupInvite | null;
  readonly token: string;
}) {
  const router = useRouter();
  const { setLocale } = useAppLocale();
  const [initData, setInitData] = useState<string | null>(embed ? null : "");
  const [membership, setMembership] = useState<{ groupId: string; role: "owner" | "member" } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const appliedOwnerLocale = useRef(false);
  const preview = initial;
  const ownerLocale = preview?.locale ?? stale?.locale ?? null;

  useLayoutEffect(() => {
    if (!ownerLocale || appliedOwnerLocale.current) {
      return;
    }
    appliedOwnerLocale.current = true;
    setLocale(ownerLocale);
  }, [ownerLocale, setLocale]);

  useEffect(() => {
    if (!embed) {
      return;
    }
    return bootTelegramWebApp((value) => {
      setInitData(value);
    });
  }, [embed]);

  useEffect(() => {
    if (!preview || initData === null || (!embed && !signedIn)) {
      return;
    }
    void getInviteMembershipAction({ initData: initData || undefined, token }).then((result) => {
      if (result.ok) {
        setMembership(result.data);
      }
    });
  }, [embed, initData, preview, signedIn, token]);

  const continueHref = embed ? "/summary?embed=tg&tab=groups" : "/groups";
  const loginHref = `/login?callbackUrl=${encodeURIComponent(`/g/${token}`)}`;

  async function onJoin() {
    setJoining(true);
    setError(null);
    const result = await joinGroupAction({ initData: initData || undefined, token });
    setJoining(false);
    if (!result.ok) {
      if (result.reason === "unauthenticated") {
        router.push(loginHref);
        return;
      }
      setError(result.error);
      return;
    }
    router.push(continueHref);
  }

  if (!preview) {
    return <InvalidInvite embed={embed} links={links} stale={stale} />;
  }

  const alreadyIn = membership !== null;

  const actions = (
    <InviteActions
      alreadyIn={alreadyIn}
      continueHref={continueHref}
      embed={embed}
      error={error}
      initData={initData}
      joining={joining}
      links={links}
      name={preview.name}
      onJoin={() => void onJoin()}
      onSignIn={() => router.push(loginHref)}
      signedIn={signedIn}
    />
  );

  return (
    <InviteFrame embed={embed} links={links}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_440px] lg:items-start lg:gap-16">
        <div className="flex flex-col gap-4 lg:gap-6">
          <InviteHost name={preview.ownerName} title={preview.ownerTitle} />
          <GroupCard preview={preview} />
        </div>
        <aside className="flex flex-col gap-4 lg:bg-surface lg:shadow-surface lg:mt-[76px] lg:gap-5 lg:rounded-[28px] lg:p-6">
          {alreadyIn ? (
            <StatusNote icon={<CircleCheckFill className="text-success size-5" />} title={<Trans>You’re already in this group</Trans>}>
              <Trans>Open Btr.me to see what’s new in {preview.name}.</Trans>
            </StatusNote>
          ) : preview.code ? (
            <InviteCode code={preview.code} />
          ) : null}
          {embed ? null : <JoinOnPhone qr={qr} />}
          {embed ? null : <DesktopStoreLink links={links} />}
          <div className="flex flex-col gap-2">{actions}</div>
        </aside>
      </div>
    </InviteFrame>
  );
}

function InviteFrame({
  children,
  embed,
  links,
}: {
  readonly children: ReactNode;
  readonly embed: boolean;
  readonly links: GroupInviteLinks;
}) {
  return (
    <div className="bg-background text-foreground flex min-h-dvh flex-col">
      <header className="shadow-[0_1px_0_var(--separator)]">
        <div className="mx-auto flex h-14 w-full max-w-[1280px] items-center justify-between px-4 lg:h-[72px] lg:px-20">
          <img alt="Btr.me" className="block h-[26px] w-auto lg:h-[30px]" height={30} src="/logo-horizontal.png" width={105} />
          {embed ? null : (
            <a className="text-accent-soft-foreground text-sm font-bold lg:text-[15px]" href={links.download}>
              <Trans>Get the app</Trans>
            </a>
          )}
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col px-4 pt-5 pb-7 lg:px-20 lg:pt-14 lg:pb-16">
        {children}
      </main>
      <footer className="mx-auto flex w-full max-w-[1280px] justify-center px-4 pb-6 lg:justify-end lg:px-20">
        <InviteLocaleSelect />
      </footer>
    </div>
  );
}

function Avatar({ name, className }: { readonly className?: string; readonly name: string | null }) {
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

function InviteHost({ name, title }: { readonly name: string | null; readonly title: string }) {
  const { t } = useLingui();
  return (
    <section aria-label={t`Invitation`} className="flex items-center gap-3 lg:gap-3.5">
      <Avatar name={name} />
      <span className="flex min-w-0 flex-col">
        <span className="text-base/[22px] lg:text-lg/[26px]">
          {name ? (
            <Trans>
              <b>{name}</b> invited you to a group
            </Trans>
          ) : (
            <Trans>You’re invited to a group</Trans>
          )}
        </span>
        {title ? <span className="text-muted text-[13px] lg:hidden">{title}</span> : null}
      </span>
    </section>
  );
}

function GroupCard({ preview }: { readonly preview: GroupInvitePreview }) {
  const { t, i18n } = useLingui();
  const owner = firstName(preview.ownerName);
  const shared = new Intl.ListFormat(i18n.locale, { style: "long", type: "conjunction" }).format(
    preview.shares.map((kind) => i18n._(SHARE_LABELS[kind])),
  );
  const perks: string[] = [];
  if (preview.shares.length > 0) {
    perks.push(owner ? t`${owner} sees your ${shared}` : t`The group owner sees your ${shared}`);
  }
  perks.push(owner ? t`${owner} can comment on your days and send you messages` : t`The group owner can comment on your days`);
  perks.push(
    preview.membersVisible
      ? t`Members see each other in the group. Leave any time`
      : owner
        ? t`Only ${owner} sees your diary. Members don’t see each other`
        : t`Only the owner sees your diary. Members don’t see each other`,
  );
  return (
    <section
      aria-label={preview.name}
      className="bg-surface shadow-surface relative flex flex-col gap-3.5 overflow-hidden rounded-3xl p-[18px] lg:gap-5 lg:rounded-[28px] lg:p-8"
    >
      <BrandStripes className="absolute top-0 right-0 h-[90px] w-[140px] lg:h-[166px] lg:w-[260px]" flipY />
      <div className="relative flex flex-col gap-1 pr-16 lg:gap-2 lg:pr-40">
        <h1 className="font-display m-0 text-[26px]/[30px] font-extrabold tracking-[-0.03em] break-words lg:text-5xl/[52px] lg:tracking-[-0.035em]">
          {preview.name}
        </h1>
        {preview.description ? (
          <p className="text-muted m-0 line-clamp-4 text-sm/5 text-pretty lg:max-w-[520px] lg:text-[17px]/[25px]">{preview.description}</p>
        ) : null}
      </div>
      {preview.memberCount !== null ? (
        <p className="relative m-0 flex items-center gap-2 text-[13px] font-bold">
          <Persons aria-hidden="true" className="text-muted size-4" />
          <Plural one="# member" other="# members" value={preview.memberCount} />
        </p>
      ) : null}
      <ul className="border-separator relative m-0 flex list-none flex-col gap-2 border-t p-0 pt-3 lg:grid lg:grid-cols-3 lg:gap-4 lg:pt-5">
        {perks.map((perk) => (
          <li className="flex items-start gap-2.5 text-sm/[19px] lg:text-[15px]/[21px]" key={perk}>
            <CircleCheckFill aria-hidden="true" className="text-success mt-px size-[18px] shrink-0 lg:size-5" />
            {perk}
          </li>
        ))}
      </ul>
    </section>
  );
}

function InviteCode({ code }: { readonly code: string }) {
  const { t } = useLingui();
  const [copied, setCopied] = useState(false);
  const [first, second] = splitInviteCode(code);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <section aria-label={t`Invite code`} className="flex flex-col gap-2">
      <span className="text-muted text-xs font-extrabold tracking-[0.06em] uppercase">
        <Trans>Invite code</Trans>
      </span>
      <div className="flex items-center gap-2">
        <div
          aria-label={t`Code ${code.split("").join(" ")}`}
          className="bg-surface-secondary font-display flex h-14 grow items-center justify-center gap-1 rounded-2xl text-[26px] font-extrabold tracking-[0.12em] lg:h-[60px] lg:gap-1.5 lg:text-[28px]"
          role="img"
        >
          <span>{first}</span>
          <span className="text-gold-500 tracking-normal">·</span>
          <span>{second}</span>
        </div>
        <Button
          aria-label={copied ? t`Copied` : t`Copy code`}
          className="bg-surface shadow-surface lg:bg-surface-secondary h-14 w-14 flex-col gap-0.5 rounded-2xl text-[10px] font-extrabold lg:h-[60px] lg:w-[60px] lg:shadow-none"
          isIconOnly
          onPress={() => void copy()}
          variant="tertiary"
        >
          <Copy aria-hidden="true" className="size-5" />
          <span className="lg:hidden">{copied ? <Trans>Copied</Trans> : <Trans>Copy</Trans>}</span>
        </Button>
      </div>
      <p className="text-muted m-0 text-xs/[17px]">
        <Trans>Or open Btr.me, go to Groups › Join with code and type it in.</Trans>
      </p>
    </section>
  );
}

function JoinOnPhone({ qr }: { readonly qr: InviteQr | null }) {
  const { t } = useLingui();
  if (!qr) {
    return null;
  }
  return (
    <div className="border-separator hidden items-center gap-[18px] border-t pt-[18px] lg:flex">
      <svg
        aria-label={t`QR code that opens this invite on your phone`}
        className="block size-[120px] shrink-0 rounded-xl bg-white p-2"
        role="img"
        shapeRendering="crispEdges"
        viewBox={`0 0 ${qr.size} ${qr.size}`}
      >
        <path d={qr.path} fill="#0d0d0d" />
      </svg>
      <span className="flex flex-col gap-1">
        <b className="font-display text-lg">
          <Trans>Join on your phone</Trans>
        </b>
        <span className="text-muted text-sm/5">
          <Trans>Scan with your iPhone camera. No Btr.me yet? Get it from the App Store, then scan again.</Trans>
        </span>
      </span>
    </div>
  );
}

function DesktopStoreLink({ links }: { readonly links: GroupInviteLinks }) {
  return (
    <a
      className="bg-ink text-paper hidden h-12 items-center gap-2.5 self-start rounded-[14px] px-4 no-underline lg:flex"
      href={links.download}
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

function InviteActions({
  alreadyIn,
  continueHref,
  embed,
  error,
  initData,
  joining,
  links,
  name,
  onJoin,
  onSignIn,
  signedIn,
}: {
  readonly alreadyIn: boolean;
  readonly continueHref: string;
  readonly embed: boolean;
  readonly error: string | null;
  readonly initData: string | null;
  readonly joining: boolean;
  readonly links: GroupInviteLinks;
  readonly name: string;
  readonly onJoin: () => void;
  readonly onSignIn: () => void;
  readonly signedIn: boolean;
}) {
  const router = useRouter();
  const errorLine = error ? (
    <p className="text-danger m-0 text-center text-sm" role="alert">
      {error}
    </p>
  ) : null;

  // Inside Telegram the web app is the app: join right here.
  if (embed) {
    return (
      <>
        {errorLine}
        {alreadyIn ? (
          <Button className="h-[52px] text-[15px]" fullWidth onPress={() => router.push(continueHref)}>
            <Trans>Open groups</Trans>
            <ArrowRight className="size-4" />
          </Button>
        ) : (
          <Button className="h-[52px] text-[15px]" fullWidth isDisabled={!initData} isPending={joining} onPress={onJoin}>
            <Trans>Join {name}</Trans>
            <ArrowRight className="size-4" />
          </Button>
        )}
      </>
    );
  }

  return (
    <>
      {errorLine}
      <a
        className={cn(buttonVariants({ fullWidth: true, size: "lg" }), "h-[52px] text-[15px] whitespace-normal lg:hidden")}
        href={links.app}
        onClick={(event) => {
          event.preventDefault();
          openAppOrStore(links);
        }}
      >
        {alreadyIn ? <Trans>Open in Btr.me</Trans> : <Trans>Join {name} in Btr.me</Trans>}
      </a>
      <p className="text-muted m-0 text-center text-[13px]/[18px] lg:hidden">
        <Trans>No app yet? This button takes you to the App Store. Install Btr.me, then open this link again.</Trans>
      </p>
      {alreadyIn ? (
        <Button className="text-[13px]" fullWidth onPress={() => router.push(continueHref)} size="sm" variant="ghost">
          <Trans>Open groups on the web</Trans>
        </Button>
      ) : (
        <Button
          className="text-[13px]"
          fullWidth
          isPending={joining}
          onPress={signedIn ? onJoin : onSignIn}
          size="sm"
          variant="ghost"
        >
          {signedIn ? <Trans>Join on the web instead</Trans> : <Trans>Sign in to join on the web</Trans>}
        </Button>
      )}
    </>
  );
}

function StatusNote({
  children,
  icon,
  title,
}: {
  readonly children: ReactNode;
  readonly icon: ReactNode;
  readonly title: ReactNode;
}) {
  return (
    <section className="bg-surface-secondary flex items-start gap-3 rounded-[18px] p-3.5" role="status">
      <span aria-hidden="true" className="bg-surface text-muted flex size-9 shrink-0 items-center justify-center rounded-xl">
        {icon}
      </span>
      <span className="flex flex-col gap-0.5">
        <b className="text-[15px]">{title}</b>
        <span className="text-muted text-[13px]/[18px]">{children}</span>
      </span>
    </section>
  );
}

function InvalidInvite({
  embed,
  links,
  stale,
}: {
  readonly embed: boolean;
  readonly links: GroupInviteLinks;
  readonly stale: StaleGroupInvite | null;
}) {
  const owner = firstName(stale?.ownerName);
  return (
    <InviteFrame embed={embed} links={links}>
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-4 lg:gap-6">
        {stale ? (
          <>
            <InviteHost name={stale.ownerName} title="" />
            <section
              aria-label={stale.groupName}
              className="bg-surface shadow-surface relative overflow-hidden rounded-3xl p-[18px] opacity-60 lg:rounded-[28px] lg:p-8"
            >
              <BrandStripes className="absolute top-0 right-0 h-[90px] w-[140px] lg:h-[140px] lg:w-[220px]" flipY />
              <h1 className="font-display relative m-0 pr-16 text-[26px]/[30px] font-extrabold tracking-[-0.03em] break-words lg:text-4xl/[42px]">
                {stale.groupName}
              </h1>
            </section>
          </>
        ) : null}
        <StatusNote
          icon={<Clock className="size-[18px]" />}
          title={
            stale?.reason === "used" ? (
              <Trans>This invite has already been used</Trans>
            ) : stale?.reason === "revoked" ? (
              <Trans>This invite was cancelled</Trans>
            ) : (
              <Trans>This invite link doesn’t work any more</Trans>
            )
          }
        >
          {stale ? (
            owner ? (
              <Trans>Personal invites work once. Ask {owner} to send you a new one.</Trans>
            ) : (
              <Trans>Personal invites work once. Ask the group owner to send you a new one.</Trans>
            )
          ) : (
            <Trans>The group owner may have reset it. Ask them for a new link, or type their code in Btr.me under Groups › Join with code.</Trans>
          )}
        </StatusNote>
        {embed ? null : (
          <div className="flex flex-col gap-2">
            <a
              className={cn(buttonVariants({ fullWidth: true, size: "lg" }), "h-[52px] text-[15px]")}
              href={links.app}
              onClick={(event) => {
                event.preventDefault();
                openAppOrStore(links);
              }}
            >
              <Trans>Open Btr.me</Trans>
            </a>
            <p className="text-muted m-0 text-center text-[13px]/[18px]">
              <Trans>No app yet? This button takes you to the App Store.</Trans>
            </p>
          </div>
        )}
      </div>
    </InviteFrame>
  );
}

function InviteLocaleSelect() {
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
