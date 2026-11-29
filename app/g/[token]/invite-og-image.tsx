import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { t } from "@lingui/core/macro";
import { ImageResponse } from "next/og";
import { stripesSvg } from "@/lib/brand-stripes";
import { loadGroupInvite } from "@/lib/group-invite-load";
import { firstName, personInitials, splitInviteCode } from "@/lib/group-invite-view";
import { getI18nInstance } from "@/lib/i18n/app-router-i18n";
import { initLingui } from "@/lib/i18n/init-lingui";

// The link preview for a group invite (iMessage, Telegram, WhatsApp…), drawn like the design's
// "Invite — link preview image": logo, who invites, the group's name and the code to type.

export const inviteImageSize = { height: 630, width: 1200 };
export const inviteImageAlt = "Btr.me group invite";

const INK = "#0d0d0d";
const MUTED = "#5e5850";
const PAPER = "#faf8f5";
const GOLD = "#c6a16c";
const CHAMPAGNE = "linear-gradient(135deg, #f0e3d0 0%, #e0c8a7 25%, #c6a16c 56%, #a9814b 100%)";

const asset = (name: string) => readFile(join(process.cwd(), "assets/og", name));

async function brandAssets() {
  const [inter, manropeMedium, manropeBold, manropeExtraBold, logo] = await Promise.all([
    asset("Inter_800ExtraBold.ttf"),
    asset("Manrope_500Medium.ttf"),
    asset("Manrope_700Bold.ttf"),
    asset("Manrope_800ExtraBold.ttf"),
    asset("logo-horizontal.png"),
  ]);
  return {
    fonts: [
      { data: inter, name: "Inter", style: "normal" as const, weight: 800 as const },
      { data: manropeMedium, name: "Manrope", style: "normal" as const, weight: 500 as const },
      { data: manropeBold, name: "Manrope", style: "normal" as const, weight: 700 as const },
      { data: manropeExtraBold, name: "Manrope", style: "normal" as const, weight: 800 as const },
    ],
    logo: `data:image/png;base64,${logo.toString("base64")}`,
  };
}

const stripes = `data:image/svg+xml;base64,${Buffer.from(stripesSvg()).toString("base64")}`;

// Long names step down so they still fit in two lines.
function titleSize(name: string): number {
  const length = Array.from(name).length;
  if (length <= 16) return 104;
  if (length <= 26) return 84;
  if (length <= 40) return 68;
  return 56;
}

export async function renderInviteImage(token: string): Promise<ImageResponse> {
  const [{ preview, stale }, { fonts, logo }] = await Promise.all([loadGroupInvite(token), brandAssets()]);
  const locale = preview?.locale ?? stale?.locale ?? "en";
  initLingui(locale);
  const i18n = getI18nInstance(locale);

  const name = preview?.name ?? stale?.groupName ?? null;
  const ownerName = preview?.ownerName ?? stale?.ownerName ?? null;
  const owner = firstName(ownerName);
  const code = preview?.code ?? null;
  const size = name ? titleSize(name) : 84;

  const invitedLine = preview
    ? owner
      ? { bold: owner, rest: t(i18n)`invited you to join` }
      : { bold: null, rest: t(i18n)`You’re invited to join` }
    : null;

  return new ImageResponse(
    <div
      style={{
        background: PAPER,
        color: INK,
        display: "flex",
        fontFamily: "Manrope",
        height: "100%",
        position: "relative",
        width: "100%",
      }}
    >
      <img alt="" height={446} src={stripes} style={{ bottom: 0, position: "absolute", right: 0 }} width={700} />
      <div
        style={{
          bottom: 64,
          display: "flex",
          flexDirection: "column",
          left: 72,
          position: "absolute",
          right: 72,
          top: 64,
        }}
      >
        <img alt="" height={40} src={logo} width={140} />
        {invitedLine ? (
          <div style={{ alignItems: "center", display: "flex", gap: 16, marginTop: 52 }}>
            <div
              style={{
                alignItems: "center",
                background: CHAMPAGNE,
                borderRadius: 999,
                display: "flex",
                fontFamily: "Inter",
                fontSize: 22,
                height: 64,
                justifyContent: "center",
                width: 64,
              }}
            >
              {personInitials(ownerName) || "B"}
            </div>
            <div style={{ color: MUTED, display: "flex", fontSize: 32, fontWeight: 500, gap: 10, lineHeight: "40px" }}>
              {invitedLine.bold ? <span style={{ color: INK, fontWeight: 800 }}>{invitedLine.bold}</span> : null}
              <span>{invitedLine.rest}</span>
            </div>
          </div>
        ) : (
          <div style={{ color: MUTED, display: "flex", fontSize: 32, fontWeight: 700, marginTop: 52 }}>
            {stale?.reason === "used"
              ? t(i18n)`This invite has already been used`
              : stale?.reason === "revoked"
                ? t(i18n)`This invite was cancelled`
                : t(i18n)`Group invite`}
          </div>
        )}
        <div
          style={{
            color: preview ? INK : MUTED,
            display: "block",
            fontFamily: "Inter",
            fontSize: size,
            letterSpacing: `${-0.045 * size}px`,
            lineClamp: 2,
            lineHeight: 1.12,
            marginTop: 14,
            maxWidth: 1000,
          }}
        >
          {name ?? t(i18n)`This invite link doesn’t work any more`}
        </div>
        <div style={{ alignItems: "center", display: "flex", gap: 20, marginTop: "auto" }}>
          {code ? (
            <div
              style={{
                alignItems: "center",
                background: "#ffffff",
                borderRadius: 24,
                boxShadow: "0 14px 40px rgba(13,13,13,0.12)",
                display: "flex",
                fontFamily: "Inter",
                fontSize: 44,
                gap: 12,
                height: 84,
                letterSpacing: "4.4px",
                padding: "0 30px",
              }}
            >
              <span>{splitInviteCode(code)[0]}</span>
              <span style={{ color: GOLD, letterSpacing: 0 }}>·</span>
              <span>{splitInviteCode(code)[1]}</span>
            </div>
          ) : null}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ fontSize: 26, fontWeight: 800 }}>
              {preview ? t(i18n)`Open in Btr.me to join` : t(i18n)`Ask the group owner for a new one`}
            </span>
            <span style={{ color: MUTED, fontSize: 22, fontWeight: 500 }}>
              {preview
                ? code
                  ? t(i18n)`Or type the code in Groups › Join with code`
                  : t(i18n)`Nutrition diary, coaching and groups`
                : t(i18n)`Btr.me · Nutrition diary, coaching and groups`}
            </span>
          </div>
        </div>
      </div>
    </div>,
    { ...inviteImageSize, fonts },
  );
}
