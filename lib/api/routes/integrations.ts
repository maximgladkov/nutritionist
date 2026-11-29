import { randomBytes } from "node:crypto";
import { z } from "zod";
import { fatSecretReportText } from "../../fatsecret-import.ts";
import type { Locale } from "../../i18n/locales.ts";
import { verifyOuraSignature } from "../../oura.ts";
import { syncOura, type OuraSyncResult } from "../../oura-sync.ts";
import { prisma } from "../../prisma.ts";
import { sealSecret, openSecret } from "../../secret-box.ts";
import { apiDeps } from "../deps.ts";
import { ApiError, invalid } from "../errors.ts";
import { readJson } from "../http.ts";
import type { RouteDefinition } from "../router.ts";
import { startFatSecretImport } from "../start-fatsecret-import.ts";

// Where FatSecret may send the user back to: the app's own links (and Expo's in development).
const RETURN_URL_PREFIXES = ["heroui-native-app://", "btrme://", "exp://", "exps://"];

function allowedReturnUrl(value: string): boolean {
  return RETURN_URL_PREFIXES.some((prefix) => value.startsWith(prefix));
}

export type FatSecretView = {
  available: boolean;
  import: {
    days: number;
    entries: number;
    error: string | null;
    finishedAt: string | null;
    month: string | null;
    monthsDone: number;
    oldestDate: string | null;
    report: string | null;
    startedAt: string | null;
    status: "idle" | "running" | "done" | "failed";
    weights: number;
  } | null;
  status: "disconnected" | "pending" | "connected";
};

async function fatSecretView(userId: string, locale: Locale): Promise<FatSecretView> {
  const available = apiDeps().fatSecret.configured();
  const row = await prisma.fatSecretConnection.findUnique({ where: { userId } });
  if (!row || (row.status !== "connected" && !row.requestToken)) {
    return { available, import: null, status: "disconnected" };
  }
  const status = row.importStatus as NonNullable<FatSecretView["import"]>["status"];
  return {
    available,
    import:
      status === "idle"
        ? null
        : {
            days: row.importedDays,
            entries: row.importedEntries,
            error: row.importError,
            finishedAt: row.importFinishedAt?.toISOString() ?? null,
            month: row.importMonth,
            monthsDone: row.importMonthsDone,
            oldestDate: row.importOldestDate,
            report:
              status === "done"
                ? fatSecretReportText({ days: row.importedDays, entries: row.importedEntries, weights: row.importedWeights }, locale)
                : null,
            startedAt: row.importStartedAt?.toISOString() ?? null,
            status,
            weights: row.importedWeights,
          },
    status: row.status === "connected" ? "connected" : "pending",
  };
}

export type OuraView = {
  available: boolean;
  lastSyncedAt: string | null;
  // disconnected | pending (sign-in started) | connected | expired (connect again)
  status: "disconnected" | "pending" | "connected" | "expired";
  // The last sync's problem: "forbidden" when Oura refused the data (membership, or the daily
  // data wasn't shared), "failed" for anything else.
  syncError: "forbidden" | "failed" | null;
};

async function ouraView(userId: string): Promise<OuraView> {
  const available = apiDeps().oura.configured();
  const row = await prisma.ouraConnection.findUnique({ where: { userId } });
  if (!row || (row.status === "pending" && !row.state)) {
    return { available, lastSyncedAt: null, status: "disconnected", syncError: null };
  }
  return {
    available,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    status: row.status === "connected" ? "connected" : row.status === "expired" ? "expired" : "pending",
    syncError: row.syncError === "forbidden" || row.syncError === "failed" ? row.syncError : null,
  };
}

// The address Oura sends the browser back to. It has to match one registered with the Oura app
// exactly; OURA_CALLBACK_ORIGIN sets it when the API is reached some other way (a tunnel).
function ouraRedirectUri(url: URL): string {
  const origin = process.env.OURA_CALLBACK_ORIGIN?.trim() || url.origin;
  return `${origin.replace(/\/$/, "")}/api/v1/integrations/oura/callback`;
}

// How long a sign-in link stays good, and how soon the app may ask for another sync.
const OURA_STATE_TTL_MS = 30 * 60_000;
const OURA_SYNC_EVERY_MS = 10 * 60_000;
// How long the sign-in waits for the first sync before sending the user back.
const FIRST_SYNC_WAIT_MS = 8_000;

// Shows the import as running straight away; the workflow takes a moment to start.
async function queueImport(userId: string): Promise<void> {
  await prisma.fatSecretConnection.update({
    data: {
      importError: null,
      importedDays: 0,
      importedEntries: 0,
      importedWeights: 0,
      importFinishedAt: null,
      importMonth: null,
      importMonthsDone: 0,
      importOldestDate: null,
      importStartedAt: apiDeps().now(),
      importStatus: "running",
    },
    where: { userId },
  });
  try {
    await (apiDeps().startFatSecretImport ?? startFatSecretImport)(userId);
  } catch (error) {
    await prisma.fatSecretConnection.update({
      data: { importError: "The import couldn't start.", importStatus: "failed" },
      where: { userId },
    });
    throw error;
  }
}

function redirectTo(url: string): Response {
  return new Response(null, { headers: { location: url }, status: 302 });
}

function withQuery(url: string, params: Record<string, string>): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${new URLSearchParams(params).toString()}`;
}

function donePage(message: string, title = "FatSecret"): Response {
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:-apple-system,system-ui,sans-serif;padding:32px;text-align:center"><p>${message}</p></body>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" }, status: 200 });
}

export const integrationRoutes: RouteDefinition[] = [
  {
    async handler({ locale, user }) {
      const [fatsecret, oura] = await Promise.all([fatSecretView(user.id, await locale()), ouraView(user.id)]);
      return { fatsecret, oura };
    },
    method: "GET",
    path: "/integrations",
  },
  {
    async handler({ request, url, user }) {
      const client = apiDeps().fatSecret;
      if (!client.configured()) {
        throw new ApiError(503, "unavailable", "FatSecret isn't available right now.");
      }
      const body = await readJson(request, z.object({ returnUrl: z.string().trim().min(1).max(500) }).strict());
      if (!allowedReturnUrl(body.returnUrl)) {
        throw invalid("returnUrl must be a link back to the app.");
      }
      // FatSecret only redirects to a public https address; FATSECRET_CALLBACK_ORIGIN sets one when
      // the API is reached some other way (a local server behind a tunnel).
      const origin = process.env.FATSECRET_CALLBACK_ORIGIN?.trim() || url.origin;
      const callbackUrl = `${origin.replace(/\/$/, "")}/api/v1/integrations/fatsecret/callback`;
      const request_ = await client.requestToken(callbackUrl);
      const pending = {
        requestSecret: sealSecret(request_.secret),
        requestToken: request_.token,
        returnUrl: body.returnUrl,
      };
      await prisma.fatSecretConnection.upsert({
        create: { ...pending, userId: user.id },
        update: pending,
        where: { userId: user.id },
      });
      return { authorizeUrl: client.authorizeUrl(request_.token) };
    },
    method: "POST",
    path: "/integrations/fatsecret/connect",
  },
  {
    // FatSecret sends the browser here after sign-in, so this can't carry our access token: the
    // one-time request token identifies whose sign-in it was.
    auth: false,
    async handler({ url }) {
      const token = url.searchParams.get("oauth_token");
      const verifier = url.searchParams.get("oauth_verifier");
      const row = token ? await prisma.fatSecretConnection.findUnique({ where: { requestToken: token } }) : null;
      if (!row || !row.requestSecret || !token) {
        return donePage("This FatSecret sign-in link has expired. Go back to the app and try again.");
      }
      const back = row.returnUrl;
      if (!verifier) {
        await prisma.fatSecretConnection.update({
          data: { requestSecret: null, requestToken: null },
          where: { userId: row.userId },
        });
        return back ? redirectTo(withQuery(back, { fatsecret: "cancelled" })) : donePage("FatSecret wasn't connected.");
      }
      try {
        const access = await apiDeps().fatSecret.accessToken({ secret: openSecret(row.requestSecret), token }, verifier);
        await prisma.fatSecretConnection.update({
          data: {
            accessSecret: sealSecret(access.secret),
            accessToken: sealSecret(access.token),
            requestSecret: null,
            requestToken: null,
            returnUrl: null,
            status: "connected",
          },
          where: { userId: row.userId },
        });
      } catch (error) {
        console.error("api: FatSecret sign-in failed", error);
        return back ? redirectTo(withQuery(back, { fatsecret: "error" })) : donePage("FatSecret sign-in failed.");
      }
      await queueImport(row.userId).catch((error: unknown) => console.error("api: FatSecret import didn't start", error));
      return back ? redirectTo(withQuery(back, { fatsecret: "connected" })) : donePage("FatSecret is connected. You can go back to the app.");
    },
    method: "GET",
    path: "/integrations/fatsecret/callback",
  },
  {
    async handler({ locale, user }) {
      const row = await prisma.fatSecretConnection.findUnique({ where: { userId: user.id } });
      if (!row || row.status !== "connected") {
        throw new ApiError(409, "not_connected", "Connect FatSecret first.");
      }
      if (row.importStatus !== "running") {
        await queueImport(user.id);
      }
      return { fatsecret: await fatSecretView(user.id, await locale()) };
    },
    method: "POST",
    path: "/integrations/fatsecret/import",
  },
  {
    // Forgets the FatSecret tokens; everything already imported stays in the diary.
    async handler({ user }) {
      await prisma.fatSecretConnection.deleteMany({ where: { userId: user.id } });
      return null;
    },
    method: "DELETE",
    path: "/integrations/fatsecret",
  },
  {
    async handler({ request, url, user }) {
      const client = apiDeps().oura;
      if (!client.configured()) {
        throw new ApiError(503, "unavailable", "Oura isn't available right now.");
      }
      const body = await readJson(request, z.object({ returnUrl: z.string().trim().min(1).max(500) }).strict());
      if (!allowedReturnUrl(body.returnUrl)) {
        throw invalid("returnUrl must be a link back to the app.");
      }
      const state = randomBytes(24).toString("base64url");
      const pending = {
        returnUrl: body.returnUrl,
        state,
        stateExpiresAt: new Date(apiDeps().now().getTime() + OURA_STATE_TTL_MS),
      };
      // Connecting again (after "expired") keeps the old tokens until the new ones arrive.
      await prisma.ouraConnection.upsert({
        create: { ...pending, userId: user.id },
        update: pending,
        where: { userId: user.id },
      });
      return { authorizeUrl: client.authorizeUrl({ redirectUri: ouraRedirectUri(url), state }) };
    },
    method: "POST",
    path: "/integrations/oura/connect",
  },
  {
    // Oura sends the browser here after sign-in, so this can't carry our access token: the
    // one-time state identifies whose sign-in it was.
    auth: false,
    async handler({ url }) {
      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");
      const row = state ? await prisma.ouraConnection.findUnique({ where: { state } }) : null;
      const now = apiDeps().now();
      if (!row || !row.stateExpiresAt || row.stateExpiresAt < now) {
        return donePage("This Oura sign-in link has expired. Go back to the app and try again.", "Oura");
      }
      const back = row.returnUrl;
      const clearState = { returnUrl: null, state: null, stateExpiresAt: null };
      if (!code) {
        // Turned down on Oura's page (error=access_denied), or closed.
        await prisma.ouraConnection.update({ data: clearState, where: { userId: row.userId } });
        return back ? redirectTo(withQuery(back, { oura: "cancelled" })) : donePage("Oura wasn't connected.", "Oura");
      }
      try {
        const client = apiDeps().oura;
        const tokens = await client.exchangeCode({ code, redirectUri: ouraRedirectUri(url) });
        // Matches webhook notifications to this user; syncing on open works without it.
        const account = await client.personalInfo(tokens.accessToken).catch((error: unknown) => {
          console.warn("api: Oura account id unavailable", error);
          return null;
        });
        await prisma.ouraConnection.update({
          data: {
            ...clearState,
            accessExpiresAt: new Date(now.getTime() + tokens.expiresIn * 1000),
            accessToken: sealSecret(tokens.accessToken),
            ouraUserId: account?.id ?? null,
            refreshToken: sealSecret(tokens.refreshToken),
            status: "connected",
            syncError: null,
            syncStartedAt: null,
          },
          where: { userId: row.userId },
        });
      } catch (error) {
        console.error("api: Oura sign-in failed", error);
        await prisma.ouraConnection.update({ data: clearState, where: { userId: row.userId } }).catch(() => undefined);
        return back ? redirectTo(withQuery(back, { oura: "error" })) : donePage("Oura sign-in failed.", "Oura");
      }
      // The first month, before heading back, so the app shows it straight away. A slow one
      // carries on after the redirect.
      const first = syncOura(row.userId);
      apiDeps().background(async () => {
        await first;
      });
      await Promise.race([first, new Promise((resolve) => setTimeout(resolve, FIRST_SYNC_WAIT_MS))]);
      return back ? redirectTo(withQuery(back, { oura: "connected" })) : donePage("Oura is connected. You can go back to the app.", "Oura");
    },
    method: "GET",
    path: "/integrations/oura/callback",
  },
  {
    // The app asks for this when it opens. Skipped when a sync ran in the last few minutes, unless
    // `force` (the user pulled to refresh on the Connections page).
    async handler({ request, user }) {
      const body = await readJson(request, z.object({ force: z.boolean().optional() }).strict().default({}));
      const row = await prisma.ouraConnection.findUnique({ where: { userId: user.id } });
      if (!row || row.status !== "connected") {
        throw new ApiError(409, "not_connected", "Connect Oura first.");
      }
      const recent = row.lastSyncedAt && apiDeps().now().getTime() - row.lastSyncedAt.getTime() < OURA_SYNC_EVERY_MS;
      const result: OuraSyncResult | "skipped" = recent && !body.force ? "skipped" : await syncOura(user.id);
      return { oura: await ouraView(user.id), result };
    },
    method: "POST",
    path: "/integrations/oura/sync",
  },
  {
    // Forgets the Oura tokens and the sleep and readiness brought in. Steps and burn already
    // counted on past days stay, the same as an import.
    async handler({ user }) {
      const row = await prisma.ouraConnection.findUnique({ where: { userId: user.id } });
      if (row?.accessToken) {
        await apiDeps()
          .oura.revoke(openSecret(row.accessToken))
          .catch((error: unknown) => console.warn("api: Oura token not revoked", error));
      }
      await prisma.$transaction([
        prisma.ouraConnection.deleteMany({ where: { userId: user.id } }),
        prisma.ouraDay.deleteMany({ where: { userId: user.id } }),
      ]);
      return null;
    },
    method: "DELETE",
    path: "/integrations/oura",
  },
  {
    // Oura checks the address when a webhook subscription is made (scripts/oura-webhooks.ts).
    auth: false,
    async handler({ url }) {
      const expected = process.env.OURA_WEBHOOK_TOKEN?.trim();
      const token = url.searchParams.get("verification_token");
      const challenge = url.searchParams.get("challenge");
      if (!expected || token !== expected || !challenge) {
        return new Response("Invalid verification token", { status: 401 });
      }
      return { challenge };
    },
    method: "GET",
    path: "/integrations/oura/webhook",
  },
  {
    // Something changed in someone's Oura data: sync their last few days, after answering (Oura
    // wants a reply within 10 seconds).
    auth: false,
    async handler({ request }) {
      const text = await request.text();
      const signed = verifyOuraSignature({
        body: text,
        signature: request.headers.get("x-oura-signature"),
        timestamp: request.headers.get("x-oura-timestamp"),
      });
      if (!signed) {
        return new Response("Invalid signature", { status: 401 });
      }
      let ouraUserId: string | null = null;
      try {
        const event = JSON.parse(text) as { user_id?: unknown };
        ouraUserId = typeof event.user_id === "string" ? event.user_id : null;
      } catch {
        // Not JSON: nothing to do.
      }
      const rows = ouraUserId
        ? await prisma.ouraConnection.findMany({ select: { userId: true }, where: { ouraUserId, status: "connected" } })
        : [];
      for (const row of rows) {
        apiDeps().background(async () => {
          await syncOura(row.userId, { days: 3 });
        });
      }
      return new Response(null, { status: 204 });
    },
    method: "POST",
    path: "/integrations/oura/webhook",
  },
];
