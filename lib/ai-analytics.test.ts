import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PostHog } from "posthog-node";
import {
  coachTurnEvents,
  errorReason,
  noteClassifierCall,
  recordAiCall,
  requestCallEvents,
  takeClassifierCalls,
  toolErrorReason,
  usageFromAiSdk,
  withAiRequest,
  type AiEvent,
  type SettledTurn,
} from "./ai-analytics.ts";

const step = (stepIndex: number, costUsd: number) => ({
  cacheReadTokens: 100,
  cacheWriteTokens: 0,
  costUsd,
  inputTokens: 1000,
  model: "anthropic/claude-sonnet-4.6",
  outputTokens: 50,
  stepIndex,
});

function turn(overrides: Partial<SettledTurn> = {}): SettledTurn {
  return {
    channel: "app",
    durationMs: 4000,
    errorCode: null,
    errorMessage: null,
    items: [
      { type: "user" },
      {
        at: "2026-12-06T10:00:00.500Z",
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.0001,
        inputTokens: 200,
        model: "google/gemini-2.5-flash-lite",
        outputTokens: 10,
        type: "ack",
      },
      {
        at: "2026-12-06T10:00:01.000Z",
        callId: "c1",
        settledAt: "2026-12-06T10:00:01.400Z",
        stepIndex: 0,
        toolName: "log_meal",
        type: "tool",
      },
      {
        at: "2026-12-06T10:00:01.000Z",
        callId: "c2",
        isError: true,
        output: { error: { code: "not_found", message: 'No food called "secret pie".' } },
        settledAt: "2026-12-06T10:00:01.200Z",
        stepIndex: 0,
        toolName: "find_food",
        type: "tool",
      },
      { at: "2026-12-06T10:00:03.000Z", stepIndex: 1, type: "assistant" },
    ],
    sessionId: "s1",
    startedAt: new Date("2026-12-06T10:00:00.000Z"),
    status: "completed",
    steps: [step(0, 0.002), step(1, 0.003)],
    turnId: "t1",
    userId: "u1",
    ...overrides,
  };
}

describe("coachTurnEvents", () => {
  it("makes a trace with an ack, a generation per step and a span per tool", () => {
    const events = coachTurnEvents(turn());
    assert.deepEqual(
      events.map((event) => [event.event, event.properties.$ai_span_name]),
      [
        ["$ai_trace", "coach_turn"],
        ["$ai_generation", "coach_ack"],
        ["$ai_generation", "coach_step_0"],
        ["$ai_generation", "coach_step_1"],
        ["$ai_span", "log_meal"],
        ["$ai_span", "find_food"],
      ],
    );
    assert.ok(events.every((event) => event.distinctId === "u1" && event.properties.$ai_trace_id === "s1:t1"));
    const [trace, , first, second, meal, find] = events;
    assert.equal(trace!.properties.cost_usd, 0.0051);
    assert.equal(trace!.properties.tool_calls, 2);
    assert.equal(first!.properties.$ai_model, "claude-sonnet-4.6");
    assert.equal(first!.properties.$ai_provider, "anthropic");
    assert.equal(first!.properties.$ai_total_cost_usd, 0.002);
    assert.equal(first!.properties.$ai_cache_read_input_tokens, 100);
    assert.equal(first!.properties.$ai_latency, 1.4);
    assert.equal(second!.properties.$ai_latency, 1.6);
    assert.equal(meal!.properties.$ai_parent_id, "s1:t1:step:0");
    assert.equal(meal!.properties.$ai_latency, 0.4);
    assert.equal(meal!.properties.$ai_is_error, undefined);
    assert.equal(find!.properties.$ai_is_error, true);
    assert.equal(find!.properties.$ai_error, "not_found");
  });

  it("names the tools each step called, for PostHog's Tools tab", () => {
    const events = coachTurnEvents(turn());
    const [first, second] = events.filter((event) => String(event.properties.$ai_span_name).startsWith("coach_step"));
    assert.equal(first!.properties.$ai_tools_called, "log_meal,find_food");
    assert.equal(first!.properties.$ai_tool_call_count, 2);
    assert.equal(second!.properties.$ai_tools_called, undefined);
  });

  it("adds the classifier's call to the turn and its cost", () => {
    noteClassifierCall("  I had   porridge ", {
      latencyMs: 300,
      model: "google/gemini-3.5-flash-lite",
      usage: { costUsd: 0.0002, inputTokens: 500, outputTokens: 40 },
    });
    noteClassifierCall("something else", { latencyMs: 100, model: "google/gemini-3.5-flash-lite" });
    const calls = takeClassifierCalls(["I had porridge"]);
    assert.equal(calls.length, 1);
    assert.deepEqual(takeClassifierCalls(["I had porridge"]), []);
    const events = coachTurnEvents(turn({ classifierCalls: calls }));
    const classify = events.find((event) => event.properties.$ai_span_name === "coach_classify")!;
    assert.equal(classify.properties.$ai_model, "gemini-3.5-flash-lite");
    assert.equal(classify.properties.$ai_total_cost_usd, 0.0002);
    assert.equal(classify.properties.$ai_latency, 0.3);
    assert.equal(events[0]!.properties.cost_usd, 0.0053);
  });

  it("marks a failed turn and its last step with the reason", () => {
    const events = coachTurnEvents(turn({ errorCode: "model_error", errorMessage: "Gateway timed out", status: "failed" }));
    const trace = events[0]!;
    assert.equal(trace.properties.$ai_is_error, true);
    assert.equal(trace.properties.$ai_error, "model_error: Gateway timed out");
    const steps = events.filter((event) => String(event.properties.$ai_span_name).startsWith("coach_step"));
    assert.equal(steps[0]!.properties.$ai_is_error, undefined);
    assert.equal(steps[1]!.properties.$ai_is_error, true);
  });

  it("gives each event the same id when a turn is sent again", () => {
    const first = coachTurnEvents(turn()).map((event) => event.uuid);
    assert.deepEqual(coachTurnEvents(turn()).map((event) => event.uuid), first);
    assert.equal(new Set(first).size, first.length);
    assert.match(first[0]!, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  });

  it("keeps turns without a person from making one", () => {
    const events = coachTurnEvents(turn({ userId: null }));
    assert.ok(events.every((event) => event.distinctId === "s1:t1" && event.properties.$process_person_profile === false));
  });
});

describe("withAiRequest", () => {
  it("sends one trace for a request however many models it calls", async () => {
    const sent: AiEvent[] = [];
    const capture = PostHog.prototype.capture;
    PostHog.prototype.capture = function (event: AiEvent) {
      sent.push(event);
    } as typeof capture;
    process.env.POSTHOG_PROJECT_TOKEN = "test";
    try {
      await withAiRequest({ route: "/foods/analyze", userId: "u1" }, async () => {
        recordAiCall({ feature: "food_photo", latencyMs: 900, model: "anthropic/claude-sonnet-4.6" });
        recordAiCall({ error: new Error("timed out"), feature: "food_match", latencyMs: 100, model: "openai/gpt-5-mini" });
      });
      await withAiRequest({ route: "/me", userId: "u1" }, async () => undefined);
    } finally {
      PostHog.prototype.capture = capture;
    }
    assert.deepEqual(
      sent.map((event) => [event.event, event.properties.$ai_span_name]),
      [
        ["$ai_generation", "food_photo"],
        ["$ai_generation", "food_match"],
        ["$ai_trace", "/foods/analyze"],
      ],
    );
    assert.equal(new Set(sent.map((event) => event.properties.$ai_trace_id)).size, 1);
    assert.ok(sent.every((event) => event.distinctId === "u1"));
    assert.equal(sent[2]!.properties.$ai_error, "Error: timed out");
  });
});

describe("requestCallEvents", () => {
  it("sends a trace and an embedding for a call outside a request", () => {
    const events = requestCallEvents({
      feature: "embeddings_query",
      latencyMs: 250,
      model: "google/gemini-embedding-001",
      spanId: "g1",
      standalone: true,
      traceId: "r1",
      usage: { inputTokens: 12 },
      userId: "u1",
    });
    assert.deepEqual(
      events.map((event) => event.event),
      ["$ai_trace", "$ai_embedding"],
    );
    assert.equal(events[0]!.properties.$ai_span_name, "embeddings_query");
    assert.equal(events[1]!.properties.$ai_input_tokens, 12);
    assert.equal(events[1]!.properties.$ai_latency, 0.25);
  });

  it("records a failed call with its reason", () => {
    const error = Object.assign(new Error("Request timed out"), { statusCode: 504 });
    const events = requestCallEvents({
      error,
      feature: "food_photo",
      latencyMs: 30_000,
      model: "anthropic/claude-sonnet-4.6",
      spanId: "g1",
      traceId: "r1",
      userId: null,
    });
    assert.equal(events.length, 1);
    assert.equal(events[0]!.event, "$ai_generation");
    assert.equal(events[0]!.properties.$ai_error, "Error 504: Request timed out");
    assert.equal(events[0]!.properties.$process_person_profile, false);
  });
});

describe("usageFromAiSdk", () => {
  it("reads tokens and the gateway's cost", () => {
    assert.deepEqual(
      usageFromAiSdk({
        providerMetadata: { gateway: { cost: "0.0042" } },
        usage: { inputTokenDetails: { cacheReadTokens: 5 }, inputTokens: 300, outputTokens: 20 },
      }),
      { cacheReadTokens: 5, cacheWriteTokens: 0, costUsd: 0.0042, inputTokens: 300, outputTokens: 20 },
    );
  });

  it("counts embedding tokens and leaves out a missing cost", () => {
    assert.deepEqual(usageFromAiSdk({ usage: { tokens: 40 } }), {
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens: 40,
      outputTokens: 0,
    });
  });
});

describe("toolErrorReason", () => {
  it("prefers the code and takes numbers out of a bare message", () => {
    assert.equal(toolErrorReason({ code: "invalid_input", message: "Weight 82.5 kg is too high" }), "invalid_input");
    assert.equal(toolErrorReason("No meal on 2026-12-01 at 08:30 with 450 kcal"), "No meal on # at # with # kcal");
  });
});

describe("errorReason", () => {
  it("takes quoted text out and caps the length", () => {
    assert.equal(errorReason(new TypeError('Cannot read "my lunch"')), "TypeError: Cannot read …");
    assert.equal(errorReason("x".repeat(400)).length, 300);
    assert.equal(errorReason(undefined), "unknown error");
  });
});
