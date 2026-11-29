export function publicAppOrigin(): string | null {
  const raw = process.env.AUTH_URL?.trim();
  if (!raw) {
    return null;
  }
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

export function telegramSummaryMiniAppUrl(): string | null {
  const origin = publicAppOrigin();
  if (!origin) {
    return null;
  }
  return `${origin}/summary?embed=tg`;
}

export function groupInviteUrl(token: string): string | null {
  const origin = publicAppOrigin();
  if (!origin) {
    return null;
  }
  return `${origin}/g/${token}`;
}

export function telegramGroupInviteUrl(token: string): string | null {
  const origin = publicAppOrigin();
  if (!origin) {
    return null;
  }
  return `${origin}/g/${token}?embed=tg`;
}

export function telegramBotStartInviteUrl(token: string): string | null {
  const raw = process.env.TELEGRAM_BOT_USERNAME?.trim();
  if (!raw) {
    return null;
  }
  const username = raw.replace(/^@/u, "");
  return `https://t.me/${username}?start=g_${token}`;
}

export function telegramShareUrl(url: string, text: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
}

export type GroupInviteLinks = {
  readonly telegramInviteUrl: string | null;
  readonly webInviteUrl: string | null;
};

export function groupInviteLinks(token: string): GroupInviteLinks {
  return {
    telegramInviteUrl: telegramBotStartInviteUrl(token),
    webInviteUrl: groupInviteUrl(token),
  };
}

// The iOS app's own link scheme (expo `scheme` in btrme-app's app.json).
const APP_SCHEME = "heroui-native-app://";
// Btr.me on the App Store (ascAppId in btrme-app's eas.json), unless APP_DOWNLOAD_URL says otherwise.
const APP_STORE_URL = "https://apps.apple.com/app/id6839730384";

export function appDownloadUrl(): string {
  const raw = process.env.APP_DOWNLOAD_URL?.trim();
  if (raw) {
    try {
      const url = new URL(raw);
      if (url.protocol === "https:" || url.protocol === "http:") {
        return url.toString();
      }
    } catch {
      // Fall through to the App Store.
    }
  }
  return APP_STORE_URL;
}

// Opens the invite in the app: it lands under Invites on the Groups tab, or in the group itself
// when you're already a member.
export function appInviteLink(token: string): string {
  return `${APP_SCHEME}invite/${encodeURIComponent(token)}`;
}

export function appGroupsLink(): string {
  return `${APP_SCHEME}groups`;
}

// Opens a shared meal in the app, where you can add its foods to your own diary.
export function appSharedMealLink(token: string): string {
  return `${APP_SCHEME}shared-meal/${encodeURIComponent(token)}`;
}

// Just opens the app (on Today).
export function appHomeLink(): string {
  return APP_SCHEME;
}
