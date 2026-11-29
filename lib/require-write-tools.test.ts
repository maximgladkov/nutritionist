import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { APP_INSTRUCTIONS, APP_LANGUAGE_REMINDER } from "./assistant/app-instructions.ts";
import {
  appendAppLanguageReminder,
  createRequireWriteToolsMiddleware,
  injectToolCategoriesContext,
  lastUserHasMedia,
  shouldRetryRequiredTools,
  toolNamesAfterLastUser,
  appTools,
  writeToolPolicy,
} from "./require-write-tools.ts";
import { formatToolCategoriesContext } from "./tool-categories.ts";

const usage = {
  inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: undefined, total: 10 },
  outputTokens: { reasoning: undefined, text: 4, total: 4 },
};

const finishStop = { raw: "stop", unified: "stop" as const };

function generateResult(text: string, toolName?: string): LanguageModelV4GenerateResult {
  return {
    content:
      toolName === undefined
        ? [{ text, type: "text" }]
        : [
            { text, type: "text" },
            { input: "{}", toolCallId: "call_1", toolName, type: "tool-call" },
          ],
    finishReason: toolName === undefined ? finishStop : { raw: "tool-calls", unified: "tool-calls" },
    usage,
  };
}

const tools: LanguageModelV4CallOptions["tools"] = [
  {
    description: "Log a meal",
    inputSchema: { type: "object" },
    name: "log_meal",
    type: "function",
  },
  {
    description: "Save goals",
    inputSchema: { type: "object" },
    name: "save_my_goals",
    type: "function",
  },
];

function userPrompt(text: string, withFile = false): LanguageModelV4Prompt {
  return [
    {
      content: withFile
        ? [
            { text, type: "text" as const },
            {
              data: { data: "abc", type: "data" as const },
              mediaType: "image/jpeg",
              type: "file" as const,
            },
          ]
        : [{ text, type: "text" as const }],
      role: "user",
    },
  ];
}

function taggedPrompt(categories: readonly string[], text = "Photo"): LanguageModelV4Prompt {
  return [
    { content: formatToolCategoriesContext(categories as never), role: "system" },
    ...userPrompt(text),
  ];
}

function params(prompt: LanguageModelV4Prompt): LanguageModelV4CallOptions {
  return { prompt, tools };
}

describe("writeToolPolicy", () => {
  it("requires a tool for a meal-tagged text turn with no tool results", () => {
    const policy = writeToolPolicy({
      categories: ["meal"],
      params: params(taggedPrompt(["meal"], "запиши молоко")),
    });
    assert.equal(policy.shouldRequire, true);
    assert.equal(policy.remainingAllowlist.includes("lookup_product"), true);
    assert.equal(policy.remainingAllowlist.includes("log_meal"), true);
    assert.equal(policy.remainingAllowlist.includes("copy_meal"), true);
    assert.equal(policy.remainingAllowlist.includes("ask_question"), true);
  });

  it("does not require tools for none", () => {
    const policy = writeToolPolicy({
      categories: ["none"],
      params: params(taggedPrompt(["none"], "how am I doing?")),
    });
    assert.equal(policy.shouldRequire, false);
    assert.deepEqual(policy.remainingAllowlist, []);
  });

  it("keeps required after only a meal tool when goals remain", () => {
    const prompt: LanguageModelV4Prompt = [
      { content: formatToolCategoriesContext(["meal", "goals"]), role: "system" },
      { content: [{ text: "log milk and set protein to 150", type: "text" }], role: "user" },
      {
        content: [{ input: "{}", toolCallId: "c1", toolName: "log_meal", type: "tool-call" }],
        role: "assistant",
      },
      {
        content: [
          {
            output: { type: "text", value: "ok" },
            toolCallId: "c1",
            toolName: "log_meal",
            type: "tool-result",
          },
        ],
        role: "tool",
      },
    ];
    const policy = writeToolPolicy({ categories: ["meal", "goals"], params: params(prompt) });
    assert.equal(policy.shouldRequire, true);
    assert.deepEqual(policy.remainingAllowlist, ["save_my_goals", "get_my_goals", "ask_question"]);
  });

  it("does not keep required for summary after a meal tool", () => {
    const prompt: LanguageModelV4Prompt = [
      { content: formatToolCategoriesContext(["meal", "summary"]), role: "system" },
      { content: [{ text: "log this and how am I doing?", type: "text" }], role: "user" },
      {
        content: [{ input: "{}", toolCallId: "c1", toolName: "log_meal", type: "tool-call" }],
        role: "assistant",
      },
    ];
    const policy = writeToolPolicy({ categories: ["meal", "summary"], params: params(prompt) });
    assert.equal(policy.shouldRequire, false);
  });
});

describe("shouldRetryRequiredTools", () => {
  it("retries a meal-tagged stop with no tools", () => {
    assert.equal(
      shouldRetryRequiredTools({
        remainingAllowlist: ["log_meal", "lookup_product"],
        shouldRequire: true,
        toolNames: [],
      }),
      true,
    );
  });

  it("does not retry when log_meal was requested", () => {
    assert.equal(
      shouldRetryRequiredTools({
        remainingAllowlist: ["log_meal", "lookup_product"],
        shouldRequire: true,
        toolNames: ["log_meal"],
      }),
      false,
    );
  });

  it("does not retry when ask_question was requested", () => {
    assert.equal(
      shouldRetryRequiredTools({
        remainingAllowlist: ["log_meal", "ask_question"],
        shouldRequire: true,
        toolNames: ["ask_question"],
      }),
      false,
    );
  });

  // Asking again would throw away the look-up and write it all again; the next step still requires one.
  it("does not retry once it called any tool", () => {
    assert.equal(
      shouldRetryRequiredTools({
        remainingAllowlist: ["log_meal"],
        shouldRequire: true,
        toolNames: ["find_foods"],
      }),
      false,
    );
  });
});

describe("prompt helpers", () => {
  it("detects a file part on the latest user message", () => {
    assert.equal(lastUserHasMedia(userPrompt("yogurt", true)), true);
    assert.equal(lastUserHasMedia(userPrompt("hi")), false);
  });

  it("reads tool names after the latest user message", () => {
    const prompt: LanguageModelV4Prompt = [
      { content: [{ text: "log milk", type: "text" }], role: "user" },
      {
        content: [{ input: "{}", toolCallId: "c1", toolName: "lookup_product", type: "tool-call" }],
        role: "assistant",
      },
    ];
    assert.deepEqual(toolNamesAfterLastUser(prompt), ["lookup_product"]);
  });

  it("injects an owned context line when missing", () => {
    const next = injectToolCategoriesContext(userPrompt("hi"), ["meal"]);
    assert.equal(next[0]?.role, "system");
    assert.match(String(next[0] && "content" in next[0] ? next[0].content : ""), /BTR_TOOL_CATEGORIES meal/);
  });

  it("injects an intent checklist when provided", () => {
    const next = injectToolCategoriesContext(userPrompt("hi"), ["meal"], [
      { category: "meal", text: "log milk" },
    ]);
    assert.match(String(next[0] && "content" in next[0] ? next[0].content : ""), /BTR_INTENTS/);
    assert.match(String(next[0] && "content" in next[0] ? next[0].content : ""), /\[meal\] log milk/);
  });
});

describe("createRequireWriteToolsMiddleware", () => {
  it("retries generate when a meal-tagged step stops without tools", async () => {
    const middleware = createRequireWriteToolsMiddleware();
    const calls: string[] = [];
    const model = {
      doGenerate: async () => {
        calls.push("retry");
        return generateResult("calling", "log_meal");
      },
    } as Pick<LanguageModelV4, "doGenerate">;
    const tagged = params(taggedPrompt(["meal"]));
    const transformed = await middleware.transformParams?.({
      model: model as LanguageModelV4,
      params: tagged,
      type: "generate",
    });
    assert.equal(transformed?.toolChoice?.type, "required");
    const result = await middleware.wrapGenerate?.({
      doGenerate: async () => {
        calls.push("first");
        return generateResult("yogurt macros");
      },
      doStream: async () => {
        throw new Error("unused");
      },
      model: model as LanguageModelV4,
      params: transformed ?? tagged,
    });
    assert.deepEqual(calls, ["first", "retry"]);
    assert.equal(result?.content.some((part) => part.type === "tool-call"), true);
  });

  it("does not require tools when the context is none", async () => {
    const middleware = createRequireWriteToolsMiddleware();
    const transformed = await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: params(taggedPrompt(["none"], "hello")),
      type: "generate",
    });
    assert.notEqual(transformed?.toolChoice?.type, "required");
  });

  it("classifies an untagged image turn instead of assuming meal", async () => {
    const classified: string[] = [];
    const middleware = createRequireWriteToolsMiddleware({
      classify: async ({ text }) => {
        classified.push(text);
        return ["none"];
      },
    });
    const transformed = await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: params(userPrompt("how much protein is in this", true)),
      type: "generate",
    });
    assert.deepEqual(classified, ["how much protein is in this"]);
    assert.notEqual(transformed?.toolChoice?.type, "required");
  });

  it("classifies an untagged text turn once", async () => {
    const classified: string[] = [];
    const middleware = createRequireWriteToolsMiddleware({
      classify: async ({ text }) => {
        classified.push(text);
        return ["meal"];
      },
    });
    const first = params(userPrompt("запиши молоко"));
    const transformed = await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: first,
      type: "generate",
    });
    await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: first,
      type: "generate",
    });
    assert.deepEqual(classified, ["запиши молоко"]);
    assert.equal(transformed?.toolChoice?.type, "required");
  });

  it("replays a stream that already called an allowlisted tool", async () => {
    const middleware = createRequireWriteToolsMiddleware();
    const parts: LanguageModelV4StreamPart[] = [
      {
        input: "{}",
        toolCallId: "call_1",
        toolName: "log_meal",
        type: "tool-call",
      },
      { finishReason: { raw: "tool-calls", unified: "tool-calls" }, type: "finish", usage },
    ];
    const tagged = await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: params(taggedPrompt(["meal"])),
      type: "stream",
    });
    const result = await middleware.wrapStream?.({
      doGenerate: async () => {
        throw new Error("unused");
      },
      doStream: async () => ({ stream: readableOf(parts) }),
      model: {} as LanguageModelV4,
      params: tagged ?? params(taggedPrompt(["meal"])),
    });
    assert.ok(result);
    const collected: LanguageModelV4StreamPart[] = [];
    const reader = result.stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      collected.push(value);
    }
    assert.deepEqual(collected, parts);
  });

  it("lets a forced step through once it calls a tool, before it ends", async () => {
    const middleware = createRequireWriteToolsMiddleware();
    let release: () => void = () => undefined;
    const later = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tagged = await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: params(taggedPrompt(["meal"])),
      type: "stream",
    });
    const result = await middleware.wrapStream?.({
      doGenerate: async () => {
        throw new Error("unused");
      },
      doStream: async () => ({
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          async start(controller) {
            controller.enqueue({ input: "{}", toolCallId: "call_1", toolName: "find_foods", type: "tool-call" });
            await later;
            controller.enqueue({ finishReason: { raw: "tool-calls", unified: "tool-calls" }, type: "finish", usage });
            controller.close();
          },
        }),
      }),
      model: {
        doStream: async () => {
          throw new Error("asked again");
        },
      } as unknown as LanguageModelV4,
      params: tagged ?? params(taggedPrompt(["meal"])),
    });
    assert.ok(result);
    const reader = result.stream.getReader();
    assert.equal((await reader.read()).value?.type, "tool-call");
    release();
    assert.equal((await reader.read()).value?.type, "finish");
  });

  it("asks a forced step again when it only wrote words", async () => {
    const middleware = createRequireWriteToolsMiddleware();
    const asked: string[] = [];
    const tagged = await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: params(taggedPrompt(["meal"])),
      type: "stream",
    });
    const result = await middleware.wrapStream?.({
      doGenerate: async () => {
        throw new Error("unused");
      },
      doStream: async () => ({ stream: readableOf([{ delta: "Logged!", id: "t", type: "text-delta" }]) }),
      model: {
        doStream: async (options: LanguageModelV4CallOptions) => {
          asked.push(String(options.toolChoice?.type));
          return { stream: readableOf([{ input: "{}", toolCallId: "call_1", toolName: "log_meal", type: "tool-call" }]) };
        },
      } as unknown as LanguageModelV4,
      params: tagged ?? params(taggedPrompt(["meal"])),
    });
    assert.ok(result);
    const reader = result.stream.getReader();
    assert.equal((await reader.read()).value?.type, "tool-call");
    assert.deepEqual(asked, ["required"]);
  });

  it("does not buffer a stream when tools are not required", async () => {
    const middleware = createRequireWriteToolsMiddleware();
    const parts: LanguageModelV4StreamPart[] = [
      { text: "Hello!", type: "text" },
      { finishReason: finishStop, type: "finish", usage },
    ];
    const original = readableOf(parts);
    const tagged = await middleware.transformParams?.({
      model: {} as LanguageModelV4,
      params: params(taggedPrompt(["none"], "hello")),
      type: "stream",
    });
    const result = await middleware.wrapStream?.({
      doGenerate: async () => {
        throw new Error("unused");
      },
      doStream: async () => ({ stream: original }),
      model: {} as LanguageModelV4,
      params: tagged ?? params(taggedPrompt(["none"], "hello")),
    });
    assert.equal(result?.stream, original);
  });
});

function readableOf(parts: readonly LanguageModelV4StreamPart[]): ReadableStream<LanguageModelV4StreamPart> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(part);
      }
      controller.close();
    },
  });
}

describe("appendAppLanguageReminder", () => {
  const ask = { content: [{ text: "What should I eat?", type: "text" as const }], role: "user" as const };
  const app = { content: `Intro\n\n${APP_INSTRUCTIONS}`, role: "system" as const };

  it("sits with the person's latest message in the app, through tool steps", () => {
    const reply = { content: [{ text: "Hola", type: "text" as const }], role: "assistant" as const };
    const next = appendAppLanguageReminder([app, ask, reply, ask, reply]);
    assert.equal(next[1], ask);
    assert.deepEqual(next[3], { ...ask, content: [...ask.content, { text: APP_LANGUAGE_REMINDER, type: "text" }] });
    assert.equal(ask.content.length, 1);
  });

  it("leaves other channels alone, even if a message quotes the heading", () => {
    const quoting = { content: [{ text: "# In the app", type: "text" as const }], role: "user" as const };
    const prompt = [{ content: "Intro", role: "system" as const }, quoting];
    assert.equal(appendAppLanguageReminder(prompt), prompt);
  });
});

describe("in the app, sorting alongside the answer", () => {
  const text = (delta: string): LanguageModelV4StreamPart => ({ delta, id: "t", type: "text-delta" });
  const call = (toolName: string): LanguageModelV4StreamPart => ({ input: "{}", toolCallId: "c", toolName, type: "tool-call" });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const stream = (parts: LanguageModelV4StreamPart[], ms = 0) => ({
    stream: new ReadableStream<LanguageModelV4StreamPart>({
      async start(controller) {
        for (const part of parts) {
          if (ms) await wait(ms);
          controller.enqueue(part);
        }
        controller.close();
      },
    }),
  });

  async function run(input: { answer: LanguageModelV4StreamPart[]; categories: "meal" | "none"; classifyMs: number; partMs?: number }) {
    const log: string[] = [];
    const middleware = createRequireWriteToolsMiddleware({
      classify: async () => {
        await wait(input.classifyMs);
        return [input.categories];
      },
    });
    const prompt: LanguageModelV4Prompt = [{ content: APP_INSTRUCTIONS, role: "system" }, ...userPrompt("I had yogurt")];
    const model = {
      doStream: async (options: LanguageModelV4CallOptions) => {
        log.push(`again ${options.toolChoice?.type}`);
        return stream([call("log_meal")]);
      },
    } as unknown as LanguageModelV4;
    const startedAt = Date.now();
    const transformed = await middleware.transformParams!({ model, params: params(prompt), type: "stream" });
    const sortedFirst = Date.now() - startedAt;
    const result = await middleware.wrapStream!({
      doGenerate: async () => {
        throw new Error("unused");
      },
      doStream: async () => stream(input.answer, input.partMs),
      model,
      params: transformed,
    });
    const parts: LanguageModelV4StreamPart[] = [];
    const reader = result.stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    return { log, ms: Date.now() - startedAt, parts, sortedFirst };
  }

  it("doesn't wait to start, and lets a plain answer through whole", async () => {
    const answer = ["a", "b", "c", "d"].map(text);
    const { log, ms, parts, sortedFirst } = await run({ answer, categories: "none", classifyMs: 200, partMs: 40 });
    assert.deepEqual(parts, answer);
    assert.deepEqual(log, []);
    assert.ok(sortedFirst < 100, String(sortedFirst));
    // Side by side, not one after the other.
    assert.ok(ms < 330, String(ms));
  });

  it("keeps the order when the answer is slower than the sorting", async () => {
    const answer = ["a", "b", "c", "d", "e"].map(text);
    const { parts } = await run({ answer, categories: "none", classifyMs: 10, partMs: 25 });
    assert.deepEqual(parts, answer);
  });

  it("asks again when something had to be logged and wasn't", async () => {
    const { log, parts } = await run({ answer: [text("Logged!")], categories: "meal", classifyMs: 30 });
    assert.deepEqual(log, ["again required"]);
    assert.deepEqual(parts, [call("log_meal")]);
  });

  it("doesn't ask again when it looks something up first", async () => {
    const { log, parts } = await run({ answer: [call("find_foods")], categories: "meal", classifyMs: 0, partMs: 60 });
    assert.deepEqual(parts, [call("find_foods")]);
    assert.deepEqual(log, []);
  });

  it("goes on at once when it's already doing something", async () => {
    const { log, ms, parts } = await run({ answer: [call("list_meals")], categories: "meal", classifyMs: 600 });
    assert.deepEqual(parts, [call("list_meals")]);
    assert.deepEqual(log, []);
    assert.ok(ms < 400, String(ms));
  });
});

function afterCalls(categories: readonly string[], text: string, calls: readonly { input: string; toolName: string }[]): LanguageModelV4Prompt {
  const prompt: LanguageModelV4Prompt = [
    { content: formatToolCategoriesContext(categories as never), role: "system" },
    { content: [{ text, type: "text" }], role: "user" },
  ];
  calls.forEach((call, index) => {
    const toolCallId = `c${String(index)}`;
    prompt.push(
      { content: [{ input: call.input, toolCallId, toolName: call.toolName, type: "tool-call" }], role: "assistant" },
      {
        content: [{ output: { type: "text", value: "ok" }, toolCallId, toolName: call.toolName, type: "tool-result" }],
        role: "tool",
      },
    );
  });
  return prompt;
}

describe("loops", () => {
  it("a meal idea shown answers a meal ask: swapping an idea no longer shows it four times", () => {
    for (const toolName of ["suggest_meal", "suggest_recipe", "show_foods"]) {
      const prompt = afterCalls(["meal"], "Swap this breakfast idea for something else", [{ input: '{"items":[]}', toolName }]);
      assert.equal(writeToolPolicy({ categories: ["meal"], params: params(prompt) }).shouldRequire, false, toolName);
    }
  });

  it("still requires the goals part after an idea is shown", () => {
    const prompt = afterCalls(["meal", "goals"], "suggest dinner and set protein to 150", [{ input: "{}", toolName: "suggest_recipe" }]);
    assert.equal(writeToolPolicy({ categories: ["meal", "goals"], params: params(prompt) }).shouldRequire, true);
  });

  // Accepted: on "log a banana and suggest dinner" an idea shown first ends the forcing of the log.
  it("an idea shown first counts for the meal part of a mixed ask", () => {
    const prompt = afterCalls(["meal"], "log a banana and suggest dinner", [{ input: "{}", toolName: "suggest_recipe" }]);
    assert.equal(writeToolPolicy({ categories: ["meal"], params: params(prompt) }).shouldRequire, false);
  });

  it("stops requiring once a call repeats with the same input", () => {
    const prompt = afterCalls(["meal", "goals"], "log milk and set protein to 150", [
      { input: '{"q":"milk"}', toolName: "lookup_product" },
      { input: '{"q":"milk"}', toolName: "lookup_product" },
    ]);
    assert.equal(writeToolPolicy({ categories: ["meal", "goals"], params: params(prompt) }).shouldRequire, false);
  });

  it("saying yes to a card answers the turn, with no filler calls after it", () => {
    const prompt = afterCalls(["meal"], "Давай, добавь", [{ input: '{"cardId":"x"}', toolName: "add_suggested_meal" }]);
    assert.equal(writeToolPolicy({ categories: ["meal"], params: params(prompt) }).shouldRequire, false);
  });
});

describe("appTools", () => {
  const all = ["suggest_meal", "suggest_recipe", "add_suggested_meal", "find_foods", "search_products", "search_conversation", "lookup_product", "save_product", "eve__task_wait", "eve__task_cancel"];
  const cardTools: LanguageModelV4CallOptions["tools"] = all.map((name) => ({
    description: name,
    inputSchema: { type: "object" },
    name,
    type: "function" as const,
  }));
  const inApp = (withPhoto: boolean, text = "Что ты предлагаешь?"): LanguageModelV4Prompt => [{ content: APP_INSTRUCTIONS, role: "system" }, ...userPrompt(text, withPhoto)];
  const names = (params: LanguageModelV4CallOptions) => (params.tools ?? []).map((tool) => tool.name);

  it("leaves a recipe as the only way to give an idea in the app, but still adds a card said yes to", () => {
    assert.deepEqual(names(appTools({ prompt: inApp(false), tools: cardTools })), ["suggest_recipe", "add_suggested_meal", "find_foods"]);
  });

  it("keeps the meal card and the packaged-food tools for a photo, a menu or a pack", () => {
    assert.deepEqual(names(appTools({ prompt: inApp(true), tools: cardTools })), ["suggest_meal", "suggest_recipe", "add_suggested_meal", "find_foods", "lookup_product", "save_product"]);
  });

  it("looks up a barcode typed in", () => {
    assert.ok(names(appTools({ prompt: inApp(false, "что это 4006381333931?"), tools: cardTools })).includes("lookup_product"));
  });

  it("drops eve's guide to the task tools it drops", () => {
    const guide = "Be warm.\n\n\nTasks\n- A call that returns a task keeps working.\n- Call eve__task_wait to wait.\n# Next\nMore.";
    const prompt: LanguageModelV4Prompt = [{ content: `${APP_INSTRUCTIONS}\n${guide}`, role: "system" }, ...userPrompt("hi")];
    const system = appTools({ prompt, tools: cardTools }).prompt[0] as { content: string };
    assert.ok(!system.content.includes("eve__task_wait") && system.content.includes("Be warm.") && system.content.includes("# Next\nMore."));
  });

  it("changes nothing outside the app", () => {
    assert.deepEqual(names(appTools({ prompt: userPrompt("what should I eat?"), tools: cardTools })), all);
  });

  it("is applied to every model call in the app", async () => {
    const middleware = createRequireWriteToolsMiddleware();
    const transformed = await middleware.transformParams?.({ model: {} as LanguageModelV4, params: { prompt: inApp(false), tools: cardTools }, type: "stream" });
    assert.deepEqual(names(transformed!), ["suggest_recipe", "add_suggested_meal", "find_foods"]);
  });
});
