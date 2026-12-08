import { createGunzip } from "node:zlib";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { config } from "dotenv";
import { Client } from "pg";
import { APP_NAME } from "./brand.ts";
import { normalizeCountryCode } from "./countries.ts";
import { parseCountryList } from "./off-country.ts";
import { slimOffDocument, type SlimOffProduct } from "./off-import.ts";
import { canEmbed, embedMissingProducts } from "./product-embeddings.ts";
import { resolveDirectDatabaseUrl } from "./prisma-url.ts";

config({ path: ".env.local" });
config();

export const OFF_JSONL_URL = "https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz";
export const OFF_DELTA_INDEX_URL = "https://static.openfoodfacts.org/data/delta/index.txt";
export const OFF_DELTA_BASE_URL = "https://static.openfoodfacts.org/data/delta/";

const STAGING_BATCH_SIZE = 2000;
const MERGE_CHUNK_SIZE = 5000;
const STATE_ID = "default";
const LOG_INTERVAL_MS = 5000;

export type ImportMode = "full" | "delta";

export type ImportStats = {
  // Products added or changed in "OffProduct".
  applied: number;
  // Products from the selected countries that the files contained, changed or not.
  kept: number;
  countryCodes: string[];
  mode: ImportMode;
  scanned: number;
  skipped: number;
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 ** 2) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 ** 3) {
    return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  }
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${rest}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${rest}s`;
  }
  return `${rest}s`;
}

export function databaseHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "database";
  }
}

function log(message: string) {
  console.log(`[off-import] ${message}`);
}

type ProgressSnapshot = {
  applied: number;
  kept: number;
  scanned: number;
  skipped: number;
};

function createProgress(label: string) {
  const started = Date.now();
  let lastLog = 0;
  let bytes = 0;
  let totalBytes: number | null = null;
  let snapshot: ProgressSnapshot = { applied: 0, kept: 0, scanned: 0, skipped: 0 };

  function line() {
    const elapsed = Date.now() - started;
    const rate = elapsed > 0 ? snapshot.scanned / (elapsed / 1000) : 0;
    const downloaded =
      totalBytes && totalBytes > 0
        ? `${formatBytes(bytes)} / ${formatBytes(totalBytes)}`
        : formatBytes(bytes);
    return `${label}: scanned ${snapshot.scanned.toLocaleString()} | kept ${snapshot.kept.toLocaleString()} | skipped ${snapshot.skipped.toLocaleString()} | ${downloaded} | ${rate.toFixed(0)} docs/s | ${formatDuration(elapsed)}`;
  }

  return {
    setTotalBytes(value: number | null) {
      totalBytes = value;
    },
    addBytes(count: number) {
      bytes += count;
      this.emit(false);
    },
    tick(next: ProgressSnapshot) {
      snapshot = next;
      this.emit(false);
    },
    done(next: ProgressSnapshot) {
      snapshot = next;
      this.emit(true);
    },
    emit(force: boolean) {
      const now = Date.now();
      if (!force && lastLog > 0 && now - lastLog < LOG_INTERVAL_MS) {
        return;
      }
      lastLog = now;
      log(`${line()}${force ? " (done)" : ""}`);
    },
  };
}

export function deltaFilesToApply(indexLines: string[], lastDeltaFile: string | null): string[] {
  const files = indexLines.map((line) => line.trim()).filter((line) => line.length > 0);
  files.sort();
  if (!lastDeltaFile) {
    return files;
  }
  return files.filter((file) => file > lastDeltaFile);
}

export function directDatabaseUrl(): string {
  return resolveDirectDatabaseUrl();
}

export async function resolveImportCountries(client: Client): Promise<string[]> {
  const codes = new Set(parseCountryList(process.env.OFF_IMPORT_COUNTRIES));
  const result = await client.query<{ country: string | null }>(
    `SELECT DISTINCT country FROM "UserProfile" WHERE country IS NOT NULL`,
  );
  for (const row of result.rows) {
    const iso = row.country ? normalizeCountryCode(row.country) : null;
    if (iso) {
      codes.add(iso);
    }
  }
  return [...codes].sort();
}

// Countries the import should cover but that no full import has loaded yet. A country is added
// as soon as one person's profile names it, and the daily files only carry products that changed
// that day, so a new country needs one pass over the full dump to get its catalogue.
export function countriesMissingFullImport(countryCodes: readonly string[], fullyImported: readonly string[]): string[] {
  const done = new Set(fullyImported);
  return countryCodes.filter((code) => !done.has(code));
}

export async function importOffProducts(requestedMode: ImportMode): Promise<ImportStats> {
  let mode = requestedMode;
  const connectionString = directDatabaseUrl();
  log(`Starting ${requestedMode} import into ${databaseHost(connectionString)}`);
  const client = new Client({ connectionString });
  log("Connecting to Postgres...");
  await client.connect();
  try {
    const countryCodes = await resolveImportCountries(client);
    if (countryCodes.length === 0) {
      throw new Error("No import countries. Set OFF_IMPORT_COUNTRIES or save a user profile country.");
    }
    log(`Countries: ${countryCodes.join(", ")}`);
    if (mode === "delta") {
      const state = await client.query<{ countryCodes: string[] | null }>(
        `SELECT "countryCodes" FROM "OffImportState" WHERE "id" = $1`,
        [STATE_ID],
      );
      const missing = countriesMissingFullImport(countryCodes, state.rows[0]?.countryCodes ?? []);
      if (missing.length > 0) {
        // One pass over the dump costs the same whatever the countries, so it loads them all.
        log(`No full import yet for ${missing.join(", ")}: running a full import instead.`);
        mode = "full";
      }
    }
    const stats: ImportStats = { applied: 0, countryCodes, kept: 0, mode, scanned: 0, skipped: 0 };
    if (mode === "full") {
      log("Downloading full JSONL dump (this can take a while)...");
      await importFromUrl(client, OFF_JSONL_URL, countryCodes, stats, "full dump");
      await client.query(
        `INSERT INTO "OffImportState" ("id", "lastDeltaFile", "lastFullImportAt", "countryCodes", "updatedAt")
         VALUES ($1, NULL, NOW(), $2, NOW())
         ON CONFLICT ("id") DO UPDATE SET
           "lastFullImportAt" = NOW(),
           "countryCodes" = EXCLUDED."countryCodes",
           "updatedAt" = NOW()`,
        [STATE_ID, countryCodes],
      );
      log("Full dump finished. Applying daily deltas...");
    }
    await importDeltas(client, countryCodes, stats);
    if (canEmbed()) {
      log("Embedding new and changed products...");
      await embedMissingProducts((sql, params) => client.query(sql, params), { log });
    } else {
      log("Skipping embeddings: set AI_GATEWAY_API_KEY to enable meaning-based search.");
    }
    return stats;
  } finally {
    await client.end();
  }
}

async function importDeltas(
  client: Client,
  countryCodes: string[],
  stats: ImportStats,
): Promise<void> {
  const state = await client.query<{ lastDeltaFile: string | null }>(
    `SELECT "lastDeltaFile" FROM "OffImportState" WHERE "id" = $1`,
    [STATE_ID],
  );
  const lastDeltaFile = state.rows[0]?.lastDeltaFile ?? null;
  log("Fetching delta index...");
  const indexResponse = await offDownload(OFF_DELTA_INDEX_URL);
  if (!indexResponse.ok) {
    throw new Error(`Open Food Facts delta index failed (${indexResponse.status})`);
  }
  const indexText = await indexResponse.text();
  const files = deltaFilesToApply(indexText.split(/\r?\n/), lastDeltaFile);
  if (files.length === 0) {
    log("No new delta files.");
    return;
  }
  log(`${files.length} delta file${files.length === 1 ? "" : "s"} to apply`);
  let latest = lastDeltaFile;
  let index = 0;
  for (const file of files) {
    index += 1;
    await importFromUrl(
      client,
      `${OFF_DELTA_BASE_URL}${file}`,
      countryCodes,
      stats,
      `delta ${index}/${files.length} ${file}`,
    );
    latest = file;
    // "countryCodes" records what a full import has loaded, so daily files leave it alone.
    await client.query(
      `INSERT INTO "OffImportState" ("id", "lastDeltaFile", "lastFullImportAt", "countryCodes", "updatedAt")
       VALUES ($1, $2, NULL, '{}', NOW())
       ON CONFLICT ("id") DO UPDATE SET
         "lastDeltaFile" = EXCLUDED."lastDeltaFile",
         "updatedAt" = NOW()`,
      [STATE_ID, latest],
    );
  }
}

// Products go into a session-only staging table first (no indexes, so loading is cheap), then one
// merge per chunk writes only the rows that are new or differ from what "OffProduct" holds. An
// unchanged product is left alone, so it costs no new row version and no index updates.
async function importFromUrl(
  client: Client,
  url: string,
  countryCodes: string[],
  stats: ImportStats,
  label: string,
): Promise<void> {
  await createStagingTable(client);
  const progress = createProgress(label);
  let batch: SlimOffProduct[] = [];
  let kept = 0;
  for await (const document of jsonDocuments(url, progress)) {
    stats.scanned += 1;
    const slim = slimOffDocument(document, countryCodes);
    if (!slim) {
      stats.skipped += 1;
    } else {
      batch.push(slim);
      kept += 1;
      if (batch.length >= STAGING_BATCH_SIZE) {
        await insertStaging(client, batch);
        batch = [];
      }
    }
    progress.tick({ scanned: stats.scanned, applied: stats.applied, kept: stats.kept + kept, skipped: stats.skipped });
  }
  if (batch.length > 0) {
    await insertStaging(client, batch);
  }
  stats.kept += kept;
  progress.done({ scanned: stats.scanned, applied: stats.applied, kept: stats.kept, skipped: stats.skipped });
  stats.applied += await mergeStaging(client, label);
}

const STAGING_TABLE = "off_import_staging";

// Column name and the type jsonb_to_recordset reads it as, in the order the merge writes them.
const STAGING_COLUMNS: [string, string][] = [
  ["barcode", "text"],
  ["name", "text"],
  ["names", "jsonb"],
  ["brands", "text"],
  ["quantity", "text"],
  ["servingSize", "text"],
  ["nutriscoreGrade", "text"],
  ["novaGroup", "integer"],
  ["ingredients", "text"],
  ["allergens", "text"],
  ["nutriments", "jsonb"],
  ["imageUrl", "text"],
  ["countryCodes", "text[]"],
  ["searchSource", "text"],
  ["lastModifiedAt", "timestamp(3)"],
];

const STAGING_COLUMN_LIST = STAGING_COLUMNS.map(([name]) => `"${name}"`).join(", ");
const STAGING_RECORD_TYPE = STAGING_COLUMNS.map(([name, type]) => `"${name}" ${type}`).join(", ");

async function createStagingTable(client: Client): Promise<void> {
  await client.query(`CREATE TEMP TABLE IF NOT EXISTS ${STAGING_TABLE} (${STAGING_RECORD_TYPE})`);
  await client.query(`TRUNCATE ${STAGING_TABLE}`);
}

// One parameter per batch: the rows as a JSON array, unpacked on the server. This stays far below
// Postgres's 65,535-parameter limit however many rows a batch holds.
async function insertStaging(client: Client, rows: SlimOffProduct[]): Promise<void> {
  await client.query(
    `INSERT INTO ${STAGING_TABLE} (${STAGING_COLUMN_LIST})
     SELECT ${STAGING_COLUMN_LIST} FROM jsonb_to_recordset($1::jsonb) AS r(${STAGING_RECORD_TYPE})`,
    [JSON.stringify(rows.map(stagingRecord))],
  );
}

export function stagingRecord(row: SlimOffProduct): Record<string, unknown> {
  return { ...row, lastModifiedAt: row.lastModifiedAt ? row.lastModifiedAt.toISOString().replace("Z", "") : null };
}

// Columns whose change makes a product worth rewriting; "updatedAt" and "embedding" follow them.
const COMPARED_COLUMNS = STAGING_COLUMNS.map(([name]) => name).filter((name) => name !== "barcode");

export function mergeStagingSql(table: string): string {
  const updates = COMPARED_COLUMNS.map((name) => `"${name}" = EXCLUDED."${name}"`);
  const current = COMPARED_COLUMNS.map((name) => `"OffProduct"."${name}"`).join(", ");
  const incoming = COMPARED_COLUMNS.map((name) => `EXCLUDED."${name}"`).join(", ");
  return `INSERT INTO "OffProduct" (${STAGING_COLUMN_LIST}, "updatedAt")
     SELECT DISTINCT ON ("barcode") ${STAGING_COLUMN_LIST}, NOW()
     FROM ${table}
     WHERE "barcode" > $1 AND "barcode" <= $2
     ORDER BY "barcode", "lastModifiedAt" DESC NULLS LAST
     ON CONFLICT ("barcode") DO UPDATE SET
       ${updates.join(",\n       ")},
       -- Names changed: drop the embedding so the next embedding pass redoes it.
       "embedding" = CASE WHEN "OffProduct"."searchSource" IS DISTINCT FROM EXCLUDED."searchSource" THEN NULL ELSE "OffProduct"."embedding" END,
       "updatedAt" = NOW()
     WHERE (${current}) IS DISTINCT FROM (${incoming})
       -- Never step back to an older edit, e.g. when an earlier daily file is applied again.
       AND (EXCLUDED."lastModifiedAt" IS NULL OR "OffProduct"."lastModifiedAt" IS NULL
         OR EXCLUDED."lastModifiedAt" >= "OffProduct"."lastModifiedAt")`;
}

const MERGE_SQL = mergeStagingSql(STAGING_TABLE);

// Merges in barcode order, a chunk at a time, so no single statement runs for long or locks many
// rows. Returns how many products were added or changed.
async function mergeStaging(client: Client, label: string): Promise<number> {
  const total = await client.query<{ count: string }>(`SELECT COUNT(DISTINCT "barcode") AS count FROM ${STAGING_TABLE}`);
  const distinct = Number(total.rows[0]?.count ?? 0);
  if (distinct === 0) {
    return 0;
  }
  await client.query(`CREATE INDEX IF NOT EXISTS ${STAGING_TABLE}_barcode_idx ON ${STAGING_TABLE} ("barcode")`);
  await client.query(`ANALYZE ${STAGING_TABLE}`);
  log(`${label}: merging ${distinct.toLocaleString()} products...`);
  const started = Date.now();
  let lastLog = started;
  let after = "";
  let merged = 0;
  let changed = 0;
  for (;;) {
    const bound = await client.query<{ barcode: string }>(
      `SELECT "barcode" FROM (
         SELECT DISTINCT "barcode" FROM ${STAGING_TABLE} WHERE "barcode" > $1 ORDER BY "barcode" LIMIT $2
       ) chunk ORDER BY "barcode" DESC LIMIT 1`,
      [after, MERGE_CHUNK_SIZE],
    );
    const upTo = bound.rows[0]?.barcode;
    if (!upTo) {
      break;
    }
    const result = await client.query(MERGE_SQL, [after, upTo]);
    changed += result.rowCount ?? 0;
    merged = Math.min(distinct, merged + MERGE_CHUNK_SIZE);
    after = upTo;
    if (Date.now() - lastLog >= LOG_INTERVAL_MS) {
      lastLog = Date.now();
      log(`${label}: merged ${merged.toLocaleString()} / ${distinct.toLocaleString()} | changed ${changed.toLocaleString()} | ${formatDuration(Date.now() - started)}`);
    }
  }
  log(`${label}: merge done, ${changed.toLocaleString()} of ${distinct.toLocaleString()} products new or changed (${formatDuration(Date.now() - started)})`);
  return changed;
}

export async function* jsonDocuments(
  url: string,
  progress: ReturnType<typeof createProgress> = createProgress(url),
  downloadOptions: ResumableDownloadOptions = {},
): AsyncGenerator<Record<string, unknown>> {
  log(`Fetching ${url}`);
  const download = resumableDownload(url, {
    ...downloadOptions,
    onStart: (totalBytes) => {
      progress.setTotalBytes(totalBytes);
      log(totalBytes ? `Streaming ${formatBytes(totalBytes)} from ${url}` : `Streaming ${url}`);
    },
    log,
  });
  const nodeStream = Readable.from(download);
  nodeStream.on("data", (chunk: Buffer | string) => {
    progress.addBytes(typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length);
  });
  const input = url.endsWith(".gz") ? nodeStream.pipe(createGunzip()) : nodeStream;
  // pipe() does not forward errors, so a download that gives up has to fail the gunzip side too.
  nodeStream.on("error", (error) => input.destroy(error));
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === "[" || trimmed === "]") {
      continue;
    }
    const jsonLine = trimmed.endsWith(",") ? trimmed.slice(0, -1) : trimmed;
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonLine);
    } catch {
      continue;
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          yield item as Record<string, unknown>;
        }
      }
    } else if (parsed && typeof parsed === "object") {
      yield parsed as Record<string, unknown>;
    }
  }
}

type DownloadFetch = (url: string, headers: Record<string, string>) => Promise<Response>;

export type ResumableDownloadOptions = {
  fetchImpl?: DownloadFetch;
  log?: (message: string) => void;
  maxRetries?: number;
  onStart?: (totalBytes: number | null) => void;
  retryDelayMs?: (attempt: number) => number;
};

// Streams a file and, when the connection drops partway (Open Food Facts closes long downloads
// now and then), asks for the rest with a Range request. If-Range makes the server send the whole
// file instead if it changed meanwhile, which is refused rather than spliced onto the old bytes.
export async function* resumableDownload(
  url: string,
  options: ResumableDownloadOptions = {},
): AsyncGenerator<Uint8Array> {
  const fetchImpl = options.fetchImpl ?? offDownload;
  const maxRetries = options.maxRetries ?? 10;
  const retryDelayMs = options.retryDelayMs ?? ((attempt: number) => Math.min(60_000, 1000 * 2 ** attempt));
  let offset = 0;
  let totalBytes: number | null = null;
  let validator: string | null = null;
  let failures = 0;
  for (;;) {
    let lastError: unknown = null;
    try {
      const headers: Record<string, string> = {};
      if (offset > 0) {
        headers.Range = `bytes=${offset}-`;
        if (validator) {
          headers["If-Range"] = validator;
        }
      }
      const response = await fetchImpl(url, headers);
      if (offset === 0) {
        if (!response.ok || !response.body) {
          throw new DownloadRefused(`Open Food Facts download failed (${response.status}) for ${url}`);
        }
        const length = Number(response.headers.get("content-length"));
        totalBytes = Number.isFinite(length) && length > 0 ? length : null;
        validator = response.headers.get("etag") ?? response.headers.get("last-modified");
        options.onStart?.(totalBytes);
      } else if (response.status !== 206 || !response.body) {
        throw new DownloadRefused(
          `Open Food Facts would not resume ${url} at byte ${offset} (${response.status}); the file may have changed.`,
        );
      }
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        offset += chunk.length;
        failures = 0;
        yield chunk;
      }
      if (totalBytes === null || offset >= totalBytes) {
        return;
      }
      lastError = new Error(`connection ended at ${formatBytes(offset)} of ${formatBytes(totalBytes)}`);
    } catch (error) {
      if (error instanceof DownloadRefused) {
        throw error;
      }
      lastError = error;
    }
    failures += 1;
    if (failures > maxRetries) {
      throw new Error(`Gave up on ${url} after ${maxRetries} retries at ${formatBytes(offset)}`, { cause: lastError });
    }
    const delay = retryDelayMs(failures);
    const reason = lastError instanceof Error ? lastError.message : String(lastError);
    options.log?.(`Download interrupted at ${formatBytes(offset)} (${reason}); resuming in ${formatDuration(delay)}...`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

class DownloadRefused extends Error {}

function offDownload(url: string, extraHeaders: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    headers: {
      Accept: "*/*",
      "User-Agent": `${APP_NAME}/0.0.0 (off-import)`,
      ...extraHeaders,
    },
  });
}
