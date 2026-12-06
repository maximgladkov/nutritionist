import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coachTurnEvents, errorReason, requestCallEvents, usageFromAiSdk, type SettledTurn } from "./ai-analytics.ts";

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
    assert.equal(trace!.properties.cost_usd, 0.005);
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
    assert.equal(find!.properties.$ai_error, "not_found: No food called ….");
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

  it("keeps turns without a person from making one", () => {
    const events = coachTurnEvents(turn({ userId: null }));
    assert.ok(events.every((event) => event.distinctId === "s1:t1" && event.properties.$process_person_profile === false));
  });
});

describe("requestCallEvents", () => {
  it("sends a trace and an embedding for embedding features", () => {
    const events = requestCallEvents({
      feature: "embeddings_query",
      latencyMs: 250,
      model: "google/gemini-embedding-001",
      route: "/foods/search",
      spanId: "g1",
      traceId: "r1",
      usage: { inputTokens: 12 },
      userId: "u1",
    });
    assert.deepEqual(
      events.map((event) => event.event),
      ["$ai_trace", "$ai_embedding"],
    );
    assert.equal(events[0]!.properties.route, "/foods/search");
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
    assert.equal(events[1]!.event, "$ai_generation");
    assert.equal(events[1]!.properties.$ai_error, "Error 504: Request timed out");
    assert.equal(events[1]!.properties.$process_person_profile, false);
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

describe("errorReason", () => {
  it("takes quoted text out and caps the length", () => {
    assert.equal(errorReason(new TypeError('Cannot read "my lunch"')), "TypeError: Cannot read …");
    assert.equal(errorReason("x".repeat(400)).length, 300);
    assert.equal(errorReason(undefined), "unknown error");
  });
});
