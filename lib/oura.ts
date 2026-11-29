import { createHmac, timingSafeEqual } from "node:crypto";
import { APP_NAME } from "./brand.ts";

// Oura API v2, with OAuth 2.0 (authorization code). Docs: https://cloud.ouraring.com/v2/docs and
// https://cloud.ouraring.com/docs/authentication
// Refresh tokens work once: every refresh returns a new pair, which must be stored right away.

const AUTHORIZE_URL = "https://cloud.ouraring.com/oauth/authorize";
const TOKEN_URL = "https://api.ouraring.com/oauth/token";
const REVOKE_URL = "https://api.ouraring.com/oauth/revoke";
const API_BASE = "https://api.ouraring.com/v2";
const REQUEST_TIMEOUT_MS = 20_000;
// Daily summaries of sleep, activity and readiness, and the account id webhooks are sent with.
export const OURA_SCOPES = "daily personal";
// Oura rejects requests that don't say who is calling.
const USER_AGENT = `${APP_NAME.replace(/\s+/g, "")}/1.0`;

export class OuraError extends Error {
  readonly status: number;
  // The OAuth error code ("invalid_grant" when a refresh token was already used or revoked).
  readonly code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.name = "OuraError";
    this.status = status;
    this.code = code;
  }
}

export type OuraTokens = { accessToken: string; expiresIn: number; refreshToken: string };

export type OuraDailyActivity = {
  active_calories?: number | null;
  day: string;
  score?: number | null;
  steps?: number | null;
  total_calories?: number | null;
};
export type OuraDailyScore = { day: string; score?: number | null };
export type OuraSleep = { day: string; total_sleep_duration?: number | null; type?: string | null };

export type OuraCollections = {
  daily_activity: OuraDailyActivity;
  daily_readiness: OuraDailyScore;
  daily_sleep: OuraDailyScore;
  sleep: OuraSleep;
};

export type OuraClient = {
  authorizeUrl(input: { redirectUri: string; state: string }): string;
  configured(): boolean;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<OuraTokens>;
  // Documents whose day is in [startDate, endDate]; the caller filters by `day` as well, since
  // the docs don't say whether the end date is included.
  list<K extends keyof OuraCollections>(
    accessToken: string,
    collection: K,
    range: { endDate: string; startDate: string },
  ): Promise<OuraCollections[K][]>;
  personalInfo(accessToken: string): Promise<{ id: string }>;
  refresh(refreshToken: string): Promise<OuraTokens>;
  revoke(accessToken: string): Promise<void>;
};

function credentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.OURA_CLIENT_ID?.trim();
  const clientSecret = process.env.OURA_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

function requireCredentials(): { clientId: string; clientSecret: string } {
  const found = credentials();
  if (!found) {
    throw new Error("OURA_CLIENT_ID and OURA_CLIENT_SECRET are not configured");
  }
  return found;
}

async function readError(response: Response): Promise<OuraError> {
  const text = await response.text().catch(() => "");
  let code: string | null = null;
  let detail = text.slice(0, 300);
  try {
    const body = JSON.parse(text) as { detail?: string; error?: string; error_description?: string; title?: string };
    code = body.error ?? null;
    detail = body.error_description ?? body.detail ?? body.title ?? detail;
  } catch {
    // Not JSON; keep the text.
  }
  return new OuraError(`Oura ${response.status}: ${detail}`, response.status, code);
}

async function tokenRequest(params: Record<string, string>): Promise<OuraTokens> {
  const { clientId, clientSecret } = requireCredentials();
  const response = await fetch(TOKEN_URL, {
    body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret }),
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": USER_AGENT },
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw await readError(response);
  }
  const body = (await response.json()) as { access_token?: string; expires_in?: number; refresh_token?: string };
  if (!body.access_token || !body.refresh_token) {
    throw new OuraError("Oura returned no tokens", 502);
  }
  return { accessToken: body.access_token, expiresIn: body.expires_in ?? 86_400, refreshToken: body.refresh_token };
}

async function get<T>(accessToken: string, path: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { authorization: `Bearer ${accessToken}`, "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw await readError(response);
  }
  return (await response.json()) as T;
}

export const ouraClient: OuraClient = {
  authorizeUrl({ redirectUri, state }) {
    const { clientId } = requireCredentials();
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: OURA_SCOPES,
      state,
    });
    return `${AUTHORIZE_URL}?${params.toString()}`;
  },
  configured() {
    return credentials() !== null;
  },
  exchangeCode({ code, redirectUri }) {
    return tokenRequest({ code, grant_type: "authorization_code", redirect_uri: redirectUri });
  },
  async list(accessToken, collection, range) {
    const documents: OuraCollections[typeof collection][] = [];
    let nextToken: string | null = null;
    // A few pages at most for the days asked for; the cap only guards against a loop.
    for (let page = 0; page < 20; page += 1) {
      const params = new URLSearchParams({ end_date: range.endDate, start_date: range.startDate });
      if (nextToken) params.set("next_token", nextToken);
      const body: { data?: OuraCollections[typeof collection][]; next_token?: string | null } = await get(
        accessToken,
        `/usercollection/${collection}?${params.toString()}`,
      );
      documents.push(...(body.data ?? []));
      nextToken = body.next_token ?? null;
      if (!nextToken) break;
    }
    return documents;
  },
  async personalInfo(accessToken) {
    const body = await get<{ id?: string }>(accessToken, "/usercollection/personal_info");
    if (!body.id) {
      throw new OuraError("Oura returned no account id", 502);
    }
    return { id: body.id };
  },
  refresh(refreshToken) {
    return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
  },
  async revoke(accessToken) {
    const response = await fetch(`${REVOKE_URL}?${new URLSearchParams({ access_token: accessToken }).toString()}`, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw await readError(response);
    }
  },
};

// Webhook subscriptions belong to the app, not to a user: they are made with the client id and
// secret (see scripts/oura-webhooks.ts).
export async function ouraWebhookRequest(method: string, path: string, body?: unknown): Promise<unknown> {
  const { clientId, clientSecret } = requireCredentials();
  const response = await fetch(`${API_BASE}/webhook${path}`, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      "user-agent": USER_AGENT,
      "x-client-id": clientId,
      "x-client-secret": clientSecret,
    },
    method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw await readError(response);
  }
  return response.status === 204 ? null : response.json();
}

function sameHex(a: string, b: string): boolean {
  const left = Buffer.from(a.toUpperCase());
  const right = Buffer.from(b.toUpperCase());
  return left.length === right.length && timingSafeEqual(left, right);
}

// Oura signs each notification with HMAC-SHA256(client secret, timestamp + JSON body), in hex.
// Their example signs the re-serialised body, so that form is accepted too.
export function verifyOuraSignature(input: { body: string; signature: string | null; timestamp: string | null }): boolean {
  const secret = credentials()?.clientSecret;
  if (!secret || !input.signature || !input.timestamp) {
    return false;
  }
  const sign = (text: string) => createHmac("sha256", secret).update(input.timestamp + text).digest("hex");
  if (sameHex(sign(input.body), input.signature)) {
    return true;
  }
  try {
    return sameHex(sign(JSON.stringify(JSON.parse(input.body))), input.signature);
  } catch {
    return false;
  }
}
