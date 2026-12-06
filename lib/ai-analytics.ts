import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { PostHog } from "posthog-node";

// AI usage and cost for PostHog's LLM analytics: one trace per coach turn or API request, with a
// generation per model call (model, tokens, cost) and a span per tool call. Never the content:
// no prompts, photos, transcripts or replies. Errors go as short technical reasons, with anything
// quoted taken out, since a quote may repeat what someone typed.
//
// Off unless POSTHOG_PROJECT_TOKEN is set (tests and local runs send nothing).

type Properties = Record<string, unknown>;

export type AiEvent = {
  distinctId: string;
  event: "$ai_embedding" | "$ai_generation" | "$ai_span" | "$ai_trace";
  properties: Properties;
  // Fixed for events that could be sent twice (a turn settled again), so PostHog keeps one.
  uuid?: string;
};

export type AiUsage = {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  // From the gateway. When it's missing PostHog works the cost out from the model and tokens.
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
};

// Who an API request is for, the trace its AI calls belong to, and what they came to.
type RequestScope = {
  calls: number;
  error?: unknown;
  route: string;
  startedAt: number;
  traceId: string;
  userId: string | null;
};

const requestScope = new AsyncLocalStorage<RequestScope>();
let client: PostHog | null | undefined;

function posthog(): PostHog | null {
  if (client !== undefined) {
    return client;
  }
  const token = process.env.POSTHOG_PROJECT_TOKEN?.trim();
  client = token
    ? new PostHog(token, {
        flushAt: 20,
        host: process.env.POSTHOG_HOST?.trim() || "https://us.i.posthog.com",
      })
    : null;
  return client;
}

export function aiAnalyticsEnabled(): boolean {
  return posthog() !== null;
}

// Runs an API request with its own AI trace, so model calls made for it are grouped and tied to
// the person. The trace itself is sent once the request is done, and only if it called a model.
export async function withAiRequest<T>(
  scope: { route: string; userId: string | null },
  work: () => Promise<T>,
): Promise<T> {
  const state: RequestScope = { ...scope, calls: 0, startedAt: Date.now(), traceId: randomUUID() };
  try {
    return await requestScope.run(state, work);
  } finally {
    if (state.calls > 0) {
      sendAiEvents([
        requestTraceEvent({
          error: state.error,
          latencyMs: Date.now() - state.startedAt,
          name: state.route,
          traceId: state.traceId,
          userId: state.userId,
        }),
      ]);
    }
  }
}

export function sendAiEvents(events: readonly AiEvent[]): void {
  const ph = posthog();
  if (!ph) {
    return;
  }
  for (const event of events) {
    try {
      ph.capture(event);
    } catch (error) {
      console.warn("ai analytics: capture failed", error);
    }
  }
}

// Sends what's queued. Serverless functions call it before they're frozen.
export async function flushAiAnalytics(): Promise<void> {
  try {
    await posthog()?.flush();
  } catch (error) {
    console.warn("ai analytics: flush failed", error);
  }
}

// One model call made for an API request (food photos, labels, matching, the home card).
export function recordAiCall(input: {
  error?: unknown;
  feature: string;
  latencyMs: number;
  model: string;
  usage?: AiUsage;
}): void {
  const scope = requestScope.getStore();
  if (!aiAnalyticsEnabled()) {
    return;
  }
  if (scope) {
    scope.calls += 1;
    if (input.error !== undefined) {
      scope.error ??= input.error;
    }
  }
  // Outside a request (a scheduled job, the agent's own tools) the call is a trace of its own.
  sendAiEvents(
    requestCallEvents({
      ...input,
      standalone: !scope,
      spanId: randomUUID(),
      traceId: scope?.traceId ?? randomUUID(),
      userId: scope?.userId ?? null,
    }),
  );
}

export function requestTraceEvent(input: {
  error?: unknown;
  latencyMs: number;
  name: string;
  traceId: string;
  userId: string | null;
}): AiEvent {
  return {
    distinctId: input.userId ?? input.traceId,
    event: "$ai_trace",
    properties: {
      ...personProperties(input.userId),
      $ai_latency: seconds(input.latencyMs),
      $ai_span_name: input.name,
      $ai_trace_id: input.traceId,
      ...(input.error !== undefined ? { $ai_error: errorReason(input.error), $ai_is_error: true } : {}),
      source: "api",
    },
  };
}

// Times `work`, a model call through the AI SDK, and records it with the usage it reports.
export async function traceAiCall<T extends AiSdkResult>(
  feature: string,
  model: string,
  work: () => Promise<T>,
): Promise<T> {
  const started = Date.now();
  try {
    const result = await work();
    recordAiCall({
      feature,
      latencyMs: Date.now() - started,
      model: result.response?.modelId || model,
      usage: usageFromAiSdk(result),
    });
    return result;
  } catch (error) {
    recordAiCall({ error, feature, latencyMs: Date.now() - started, model });
    throw error;
  }
}

// The call's generation (or embedding), and with `standalone` a trace around it.
export function requestCallEvents(input: {
  error?: unknown;
  feature: string;
  latencyMs: number;
  model: string;
  spanId: string;
  standalone?: boolean;
  traceId: string;
  usage?: AiUsage;
  userId: string | null;
}): AiEvent[] {
  const distinctId = input.userId ?? input.traceId;
  const person = personProperties(input.userId);
  const failed = input.error !== undefined;
  const embedding = input.feature.startsWith("embeddings");
  return [
    ...(input.standalone
      ? [
          requestTraceEvent({
            error: input.error,
            latencyMs: input.latencyMs,
            name: input.feature,
            traceId: input.traceId,
            userId: input.userId,
          }),
        ]
      : []),
    {
      distinctId,
      event: embedding ? "$ai_embedding" : "$ai_generation",
      properties: {
        ...person,
        ...modelProperties(input.model),
        ...usageProperties(input.usage),
        $ai_latency: seconds(input.latencyMs),
        $ai_parent_id: input.traceId,
        $ai_span_id: input.spanId,
        $ai_span_name: input.feature,
        $ai_trace_id: input.traceId,
        ...(failed ? { $ai_error: errorReason(input.error), $ai_is_error: true } : {}),
        source: "api",
      },
    },
  ];
}

// The coach's turn, built from its saved transcript once it has settled.
export type SettledTurn = {
  channel: string;
  durationMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  items: readonly TurnItem[];
  sessionId: string;
  startedAt: Date;
  status: string;
  steps: readonly TurnStep[];
  turnId: string;
  userId: string | null;
  // The model calls that worked out which tools the message needs (see noteClassifierCall).
  classifierCalls?: readonly ClassifierCall[];
};

export type ClassifierCall = {
  error?: unknown;
  latencyMs: number;
  model: string;
  usage?: AiUsage;
};

type TurnItem =
  | {
      at: string;
      cacheReadTokens: number;
      cacheWriteTokens: number;
      costUsd: number;
      inputTokens: number;
      model: string;
      outputTokens: number;
      type: "ack";
    }
  | { at: string; stepIndex: number; type: "assistant" }
  | {
      at: string;
      callId: string;
      isError?: boolean;
      output?: unknown;
      settledAt?: string;
      stepIndex: number;
      toolName: string;
      type: "tool";
    }
  | { text?: string; type: "user" };

type TurnStep = {
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  inputTokens: number;
  model: string;
  outputTokens: number;
  stepIndex: number;
};

export function coachTurnEvents(turn: SettledTurn): AiEvent[] {
  const traceId = `${turn.sessionId}:${turn.turnId}`;
  const distinctId = turn.userId ?? traceId;
  const person = personProperties(turn.userId);
  const common = { ...person, $ai_session_id: turn.sessionId, $ai_trace_id: traceId, channel: turn.channel, source: "coach" };
  const failed = turn.status === "failed";
  const events: AiEvent[] = [];

  for (const item of turn.items) {
    if (item.type !== "ack") {
      continue;
    }
    events.push({
      distinctId,
      event: "$ai_generation",
      properties: {
        ...common,
        ...modelProperties(item.model),
        ...usageProperties(item),
        $ai_parent_id: traceId,
        $ai_span_id: `${traceId}:ack`,
        $ai_span_name: "coach_ack",
      },
    });
  }

  (turn.classifierCalls ?? []).forEach((call, index) => {
    events.push({
      distinctId,
      event: "$ai_generation",
      properties: {
        ...common,
        ...modelProperties(call.model),
        ...usageProperties(call.usage),
        $ai_latency: seconds(call.latencyMs),
        $ai_parent_id: traceId,
        $ai_span_id: `${traceId}:classify:${index}`,
        $ai_span_name: "coach_classify",
        ...(call.error !== undefined ? { $ai_error: errorReason(call.error), $ai_is_error: true } : {}),
      },
    });
  });

  // A step's time runs from the end of the one before it (or the turn's start) to its last output.
  let previousEnd = turn.startedAt.getTime();
  for (const step of [...turn.steps].sort((a, b) => a.stepIndex - b.stepIndex)) {
    const stepItems = turn.items.filter(
      (item): item is Extract<TurnItem, { stepIndex: number }> => "stepIndex" in item && item.stepIndex === step.stepIndex,
    );
    const end = latestTime(stepItems.map((item) => ("settledAt" in item && item.settledAt) || item.at));
    const stepId = `${traceId}:step:${step.stepIndex}`;
    events.push({
      distinctId,
      event: "$ai_generation",
      properties: {
        ...common,
        ...modelProperties(step.model),
        ...usageProperties(step),
        ...(end !== null && end >= previousEnd ? { $ai_latency: seconds(end - previousEnd) } : {}),
        $ai_parent_id: traceId,
        $ai_span_id: stepId,
        $ai_span_name: `coach_step_${step.stepIndex}`,
        ...(failed && step === turn.steps.at(-1) ? { $ai_error: turnError(turn), $ai_is_error: true } : {}),
        ...toolsCalled(stepItems),
        tool_calls: stepItems.filter((item) => item.type === "tool").length,
      },
    });
    if (end !== null) {
      previousEnd = Math.max(previousEnd, end);
    }
  }

  for (const item of turn.items) {
    if (item.type !== "tool") {
      continue;
    }
    const started = Date.parse(item.at);
    const settled = item.settledAt ? Date.parse(item.settledAt) : NaN;
    events.push({
      distinctId,
      event: "$ai_span",
      properties: {
        ...common,
        $ai_parent_id: `${traceId}:step:${item.stepIndex}`,
        $ai_span_id: `${traceId}:tool:${item.callId}`,
        $ai_span_name: item.toolName,
        ...(Number.isFinite(started) && Number.isFinite(settled) && settled >= started
          ? { $ai_latency: seconds(settled - started) }
          : {}),
        ...(item.isError ? { $ai_error: toolErrorReason(item.output), $ai_is_error: true } : {}),
        tool: item.toolName,
      },
    });
  }

  const classifierUsage = (turn.classifierCalls ?? []).map((call) => ({
    costUsd: call.usage?.costUsd ?? 0,
    inputTokens: count(call.usage?.inputTokens),
    outputTokens: count(call.usage?.outputTokens),
  }));
  const totals = [...turn.steps, ...turn.items.filter((item) => item.type === "ack"), ...classifierUsage].reduce(
    (sum, step) => ({
      cost: sum.cost + step.costUsd,
      input: sum.input + step.inputTokens,
      output: sum.output + step.outputTokens,
    }),
    { cost: 0, input: 0, output: 0 },
  );
  events.unshift({
    distinctId,
    event: "$ai_trace",
    properties: {
      ...common,
      ...(turn.durationMs !== null ? { $ai_latency: seconds(turn.durationMs) } : {}),
      $ai_span_name: "coach_turn",
      ...(failed ? { $ai_error: turnError(turn), $ai_is_error: true } : {}),
      cost_usd: round(totals.cost),
      input_tokens: totals.input,
      output_tokens: totals.output,
      status: turn.status,
      steps: turn.steps.length,
      tool_calls: turn.items.filter((item) => item.type === "tool").length,
    },
  });
  // A turn finalized twice sends the same ids again, which PostHog keeps once.
  return events.map((event) => ({
    ...event,
    uuid: stableUuid(`${event.event}:${String(event.properties.$ai_span_id ?? event.properties.$ai_trace_id)}`),
  }));
}

// What PostHog's Tools tab reads. It would take them from the model's reply, which isn't sent.
function toolsCalled(items: readonly TurnItem[]): Properties {
  const names = items.flatMap((item) => (item.type === "tool" ? [item.toolName] : []));
  return names.length > 0 ? { $ai_tool_call_count: names.length, $ai_tools_called: [...new Set(names)].join(",") } : {};
}

// The coach's tool classifier runs inside the model middleware, which doesn't know the turn. It
// leaves its call here under the message it classified, and the turn takes it when it settles.
// Both run in the agent's process; a call nobody takes is dropped after a few minutes.
const CLASSIFIER_KEEP_MS = 5 * 60_000;
const classifierCalls: { at: number; call: ClassifierCall; text: string }[] = [];

function messageKey(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function noteClassifierCall(text: string, call: ClassifierCall): void {
  const now = Date.now();
  while (classifierCalls.length > 0 && (now - classifierCalls[0]!.at > CLASSIFIER_KEEP_MS || classifierCalls.length > 200)) {
    classifierCalls.shift();
  }
  const key = messageKey(text);
  if (key) {
    classifierCalls.push({ at: now, call, text: key });
  }
}

// The calls for any of these messages. The middleware may see the message with context added, so
// one containing the other counts.
export function takeClassifierCalls(texts: readonly string[]): ClassifierCall[] {
  const keys = texts.map(messageKey).filter(Boolean);
  const taken: ClassifierCall[] = [];
  for (let index = classifierCalls.length - 1; index >= 0; index -= 1) {
    const entry = classifierCalls[index]!;
    if (keys.some((key) => entry.text === key || entry.text.includes(key) || key.includes(entry.text))) {
      taken.unshift(entry.call);
      classifierCalls.splice(index, 1);
    }
  }
  return taken;
}

function stableUuid(key: string): string {
  const hex = createHash("sha256").update(key).digest("hex");
  // Shaped as a version 5 style UUID so PostHog accepts it.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export type AiSdkResult = {
  providerMetadata?: unknown;
  response?: { modelId?: string };
  usage?: {
    inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
    inputTokens?: number;
    outputTokens?: number;
    raw?: unknown;
    tokens?: number;
  };
};

export function usageFromAiSdk(result: AiSdkResult): AiUsage {
  const usage = result.usage;
  const cost = costFrom(result.providerMetadata) || costFrom(usage?.raw);
  return {
    cacheReadTokens: count(usage?.inputTokenDetails?.cacheReadTokens),
    cacheWriteTokens: count(usage?.inputTokenDetails?.cacheWriteTokens),
    ...(cost > 0 ? { costUsd: cost } : {}),
    inputTokens: count(usage?.inputTokens ?? usage?.tokens),
    outputTokens: count(usage?.outputTokens),
  };
}

// A short reason for a failure: an error's code or name and its message, with quoted text taken
// out and the length capped.
export function errorReason(error: unknown): string {
  const raw = rawReason(error);
  const cleaned = raw
    .replace(/"[^"]*"|“[^”]*”|«[^»]*»|'[^'\s][^']*'/gu, "…")
    .replace(/\s+/gu, " ")
    .trim();
  return (cleaned || "unknown error").slice(0, 300);
}

function rawReason(error: unknown): string {
  if (error === null || error === undefined) {
    return "";
  }
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const status = (error as { statusCode?: unknown }).statusCode;
    const label = [typeof code === "string" ? code : error.name, typeof status === "number" ? String(status) : ""]
      .filter(Boolean)
      .join(" ");
    return label ? `${label}: ${error.message}` : error.message;
  }
  if (typeof error === "object") {
    const record = error as Record<string, unknown>;
    const nested = record.error ?? record.reason;
    if (nested !== undefined && nested !== error) {
      const inner = rawReason(nested);
      if (inner) {
        return inner;
      }
    }
    const code = typeof record.code === "string" ? record.code : "";
    const message = typeof record.message === "string" ? record.message : "";
    if (code || message) {
      return [code, message].filter(Boolean).join(": ");
    }
  }
  return "";
}

// A tool's failure can be about the person's own entries, so it says less: the error's code when
// it has one, otherwise its reason with every number taken out too (amounts, weights, dates).
export function toolErrorReason(output: unknown): string {
  const code = codeOf(output);
  return code ?? errorReason(output).replace(/\d+(?:[.,:/-]\d+)*/gu, "#");
}

function codeOf(value: unknown, depth = 0): string | undefined {
  if (value === null || typeof value !== "object" || depth > 2) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.code === "string" && record.code.trim()) {
    return record.code.trim().slice(0, 100);
  }
  return codeOf(record.error, depth + 1);
}

function turnError(turn: SettledTurn): string {
  return errorReason({ code: turn.errorCode ?? undefined, message: turn.errorMessage ?? undefined }) || "failed";
}

function personProperties(userId: string | null): Properties {
  // Calls with no signed-in person don't make anonymous people in PostHog.
  return userId ? {} : { $process_person_profile: false };
}

function modelProperties(model: string): Properties {
  const name = model.replace(/^gateway\//u, "");
  const slash = name.indexOf("/");
  return {
    $ai_model: slash > 0 ? name.slice(slash + 1) : name,
    $ai_provider: slash > 0 ? name.slice(0, slash) : "gateway",
    model: name,
  };
}

function usageProperties(usage: AiUsage | undefined): Properties {
  if (!usage) {
    return {};
  }
  return {
    $ai_input_tokens: count(usage.inputTokens),
    $ai_output_tokens: count(usage.outputTokens),
    ...(count(usage.cacheReadTokens) > 0 ? { $ai_cache_read_input_tokens: count(usage.cacheReadTokens) } : {}),
    ...(count(usage.cacheWriteTokens) > 0 ? { $ai_cache_creation_input_tokens: count(usage.cacheWriteTokens) } : {}),
    ...(usage.costUsd !== undefined && usage.costUsd > 0 ? { $ai_total_cost_usd: round(usage.costUsd) } : {}),
  };
}

function latestTime(values: readonly string[]): number | null {
  const times = values.map((value) => Date.parse(value)).filter(Number.isFinite);
  return times.length > 0 ? Math.max(...times) : null;
}

function seconds(ms: number): number {
  return Math.round(ms) / 1000;
}

function round(usd: number): number {
  return Math.round(usd * 1e6) / 1e6;
}

function count(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function costFrom(value: unknown, depth = 0): number {
  if (value === null || value === undefined || depth > 4) {
    return 0;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return value.trim() && Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value !== "object") {
    return 0;
  }
  const record = value as Record<string, unknown>;
  for (const key of ["cost", "costUsd", "totalCost", "total_cost"]) {
    const found = costFrom(record[key], depth + 1);
    if (found > 0) {
      return found;
    }
  }
  for (const nested of Object.values(record)) {
    if (nested !== null && typeof nested === "object") {
      const found = costFrom(nested, depth + 1);
      if (found > 0) {
        return found;
      }
    }
  }
  return 0;
}
