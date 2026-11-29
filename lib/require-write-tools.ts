import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4Message,
  LanguageModelV4Prompt,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from "@ai-sdk/provider";
import type { LanguageModelMiddleware } from "ai";
import { LANGUAGE_HEADING } from "./assistant/settings.ts";
import { APP_INSTRUCTIONS_HEADING, APP_LANGUAGE_REMINDER } from "./assistant/app-instructions.ts";
import {
  TOOL_INTENTS_CONTEXT_PREFIX,
  formatIntentPlanContext,
  formatToolCategoriesContext,
  parseToolCategoriesContext,
  remainingWriteAllowlist,
  remainingWriteCategories,
  requiredWriteStepCap,
  type ToolCategory,
  type ToolIntent,
} from "./tool-categories.ts";

export type ClassifyToolPlan = {
  categories: readonly ToolCategory[];
  intents?: readonly ToolIntent[];
};

export type ClassifyToolCategories = (input: {
  text: string;
}) => Promise<readonly ToolCategory[] | ClassifyToolPlan>;

export function promptText(prompt: LanguageModelV4Prompt): string {
  const parts: string[] = [];
  for (const message of prompt) {
    if (message.role === "system") {
      parts.push(message.content);
      continue;
    }
    for (const part of message.content) {
      if ("text" in part && typeof part.text === "string") {
        parts.push(part.text);
      }
    }
  }
  return parts.join("\n");
}

export function lastUserMessage(prompt: LanguageModelV4Prompt): LanguageModelV4Message | undefined {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    const message = prompt[index];
    if (message?.role === "user") {
      return message;
    }
  }
  return undefined;
}

export function lastUserText(prompt: LanguageModelV4Prompt): string {
  const message = lastUserMessage(prompt);
  if (message === undefined || message.role !== "user") {
    return "";
  }
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

export function lastUserHasMedia(prompt: LanguageModelV4Prompt): boolean {
  const message = lastUserMessage(prompt);
  if (message === undefined || message.role !== "user") {
    return false;
  }
  return message.content.some((part) => part.type === "file");
}

export function lastUserIndex(prompt: LanguageModelV4Prompt): number {
  for (let index = prompt.length - 1; index >= 0; index -= 1) {
    if (prompt[index]?.role === "user") {
      return index;
    }
  }
  return -1;
}

export function toolNamesAfterLastUser(prompt: LanguageModelV4Prompt): string[] {
  const start = lastUserIndex(prompt);
  if (start < 0) {
    return [];
  }
  const names: string[] = [];
  for (const message of prompt.slice(start + 1)) {
    if (message.role === "system") {
      continue;
    }
    for (const part of message.content) {
      if (part.type === "tool-call" || part.type === "tool-result") {
        names.push(part.toolName);
      }
    }
  }
  return names;
}

export function toolCallRoundsAfterLastUser(prompt: LanguageModelV4Prompt): number {
  const start = lastUserIndex(prompt);
  if (start < 0) {
    return 0;
  }
  let rounds = 0;
  for (const message of prompt.slice(start + 1)) {
    if (message.role !== "assistant") {
      continue;
    }
    if (message.content.some((part) => part.type === "tool-call")) {
      rounds += 1;
    }
  }
  return rounds;
}

// The same tool with the same input twice in a turn: requiring yet another call would only repeat it.
export function repeatsToolCallAfterLastUser(prompt: LanguageModelV4Prompt): boolean {
  const start = lastUserIndex(prompt);
  if (start < 0) {
    return false;
  }
  const seen = new Set<string>();
  for (const message of prompt.slice(start + 1)) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.content) {
      if (part.type !== "tool-call") {
        continue;
      }
      const key = `${part.toolName} ${typeof part.input === "string" ? part.input : JSON.stringify(part.input)}`;
      if (seen.has(key)) {
        return true;
      }
      seen.add(key);
    }
  }
  return false;
}

export function toolNamesFromModelContent(content: readonly LanguageModelV4Content[]): string[] {
  return content.filter((part) => part.type === "tool-call").map((part) => part.toolName);
}

export function toolNamesFromStreamParts(parts: readonly LanguageModelV4StreamPart[]): string[] {
  return parts.filter((part) => part.type === "tool-call").map((part) => part.toolName);
}

export function paramsHaveCallableTools(params: LanguageModelV4CallOptions): boolean {
  return params.tools?.some((tool) => tool.type === "function") === true;
}

export function categoriesFromPrompt(prompt: LanguageModelV4Prompt): ToolCategory[] | null {
  return parseToolCategoriesContext(promptText(prompt));
}

export function prependSystemLine(prompt: LanguageModelV4Prompt, line: string): LanguageModelV4Prompt {
  const first = prompt[0];
  if (first?.role === "system") {
    return [{ ...first, content: `${line}\n${first.content}` }, ...prompt.slice(1)];
  }
  return [{ content: line, role: "system" }, ...prompt];
}

// Only in the app, where every turn answers something the person just said.
export function appendAppLanguageReminder(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
  const inApp = isInApp(prompt);
  const index = lastUserIndex(prompt);
  const message = prompt[index];
  if (!inApp || message?.role !== "user") {
    return prompt;
  }
  const next = [...prompt];
  // A chosen language goes before the one they happen to write in.
  const chosen = prompt
    .flatMap((row) => (row.role === "system" ? [new RegExp(`${LANGUAGE_HEADING} (\\p{L}+)`, "u").exec(row.content)?.[1]] : []))
    .find((language) => language !== undefined);
  const text = chosen ? `[App note, not from the user: reply in ${chosen}, whatever language anything else is in.]` : APP_LANGUAGE_REMINDER;
  next[index] = { ...message, content: [...message.content, { text, type: "text" }] };
  return next;
}

// In the app an idea for a meal is a recipe to save and cook, and food goes in the diary once it's
// eaten. suggest_meal (a card with an Add button) stays only for a dish picked from a menu photo, so
// it's offered while a photo is among the recent messages. Told this in words, the model still
// copied the meal cards earlier in a chat.
export const MEAL_CARD_TOOL = "suggest_meal";

// Every tool is sent with every call, about 8k tokens of the prompt, so the app gets only those it
// can use. Never there: Telegram's chat search (the app has search_past_chats), the name search
// find_foods replaces, and eve's task tools, since no tool here runs as a task. With a photo or a
// typed barcode: the meal card for a menu dish, and reading or saving a packaged food.
const NOT_IN_APP: readonly string[] = ["search_conversation", "search_products", "eve__task_wait", "eve__task_cancel"];
const WITH_A_PHOTO: readonly string[] = [MEAL_CARD_TOOL, "lookup_product", "save_product"];
const BARCODE = /\b\d{8,14}\b/u;

export function appTools(params: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const tools = params.tools;
  if (!tools || !isInApp(params.prompt)) {
    return params;
  }
  const photo = params.prompt.some((message) => message.role === "user" && message.content.some((part) => part.type === "file"));
  const barcode = BARCODE.test(lastUserText(params.prompt));
  const kept = tools.filter(
    (tool) => !NOT_IN_APP.includes(tool.name) && (photo || !WITH_A_PHOTO.includes(tool.name) || (barcode && tool.name === "lookup_product")),
  );
  return kept.length === tools.length ? params : { ...params, prompt: withoutTaskGuide(params.prompt), tools: kept };
}

// eve explains its task tools in the system prompt; without them the explanation is only length.
const TASK_GUIDE = /\n+Tasks\n(?:- [^\n]*(?:\n|$))+/u;

function withoutTaskGuide(prompt: LanguageModelV4Prompt): LanguageModelV4Prompt {
  return prompt.map((message) =>
    message.role === "system" && TASK_GUIDE.test(message.content) ? { ...message, content: message.content.replace(TASK_GUIDE, "\n") } : message,
  );
}

function isInApp(prompt: LanguageModelV4Prompt): boolean {
  return prompt.some((message) => message.role === "system" && message.content.includes(APP_INSTRUCTIONS_HEADING));
}

export function injectToolCategoriesContext(
  prompt: LanguageModelV4Prompt,
  categories: readonly ToolCategory[],
  intents: readonly ToolIntent[] = [],
): LanguageModelV4Prompt {
  let next = prompt;
  if (categoriesFromPrompt(prompt) === null) {
    next = prependSystemLine(next, formatToolCategoriesContext(categories));
  }
  const plan = formatIntentPlanContext(intents);
  if (plan !== null && !promptText(next).includes(TOOL_INTENTS_CONTEXT_PREFIX)) {
    next = prependSystemLine(next, plan);
  }
  return next;
}

export function writeToolPolicy(input: {
  categories: readonly ToolCategory[];
  params: LanguageModelV4CallOptions;
}): {
  remainingAllowlist: string[];
  shouldRequire: boolean;
} {
  const remainingAllowlist = remainingWriteAllowlist({
    categories: input.categories,
    toolNames: toolNamesAfterLastUser(input.params.prompt),
  });
  const remaining = remainingWriteCategories({
    categories: input.categories,
    toolNames: toolNamesAfterLastUser(input.params.prompt),
  });
  const shouldRequire =
    remainingAllowlist.length > 0 &&
    paramsHaveCallableTools(input.params) &&
    toolCallRoundsAfterLastUser(input.params.prompt) < requiredWriteStepCap(input.categories) &&
    !repeatsToolCallAfterLastUser(input.params.prompt) &&
    remaining.length > 0;
  return { remainingAllowlist, shouldRequire };
}

export function shouldRetryRequiredTools(input: {
  remainingAllowlist: readonly string[];
  shouldRequire: boolean;
  toolNames: readonly string[];
}): boolean {
  if (!input.shouldRequire || input.remainingAllowlist.length === 0) {
    return false;
  }
  // Any tool call is progress: asking again would throw it away and write it all over, and the next
  // step is still required to call one.
  return input.toolNames.length === 0;
}

export function createRequireWriteToolsMiddleware(options?: {
  classify?: ClassifyToolCategories;
}): LanguageModelMiddleware {
  const classify = options?.classify;
  const classified = new Map<string, ClassifyToolPlan>();
  // What the person wants, being worked out while the model is already answering. By the prompt it's for.
  const pending = new WeakMap<LanguageModelV4Prompt, Promise<ClassifyToolPlan>>();
  return {
    specificationVersion: "v4",
    async transformParams({ params }) {
      // In the app someone is watching or listening for the answer, so it isn't kept waiting.
      if (isInApp(params.prompt) && isUnclassified(params.prompt, classify, classified)) {
        const prompt = appendAppLanguageReminder(params.prompt);
        const plan = resolveCategories(params.prompt, classify, classified);
        plan.catch(() => undefined);
        pending.set(prompt, plan);
        return appTools({ ...params, prompt });
      }
      const resolved = await resolveCategories(params.prompt, classify, classified);
      const prompt = appendAppLanguageReminder(
        injectToolCategoriesContext(params.prompt, resolved.categories, resolved.intents),
      );
      const policy = writeToolPolicy({ categories: resolved.categories, params: { ...params, prompt } });
      if (!policy.shouldRequire) {
        return appTools({ ...params, prompt });
      }
      return appTools({ ...params, prompt, toolChoice: { type: "required" } });
    },
    async wrapGenerate({ doGenerate, params: given, model }) {
      const waiting = pending.get(given.prompt);
      const [result, plan] = await Promise.all([doGenerate(), waiting]);
      const params = plan ? withPlan(given, plan) : given;
      const policy = policyFromParams(params);
      if (
        !shouldRetryRequiredTools({
          remainingAllowlist: policy.remainingAllowlist,
          shouldRequire: policy.shouldRequire,
          toolNames: toolNamesFromModelContent(result.content),
        })
      ) {
        return result;
      }
      return model.doGenerate({ ...params, toolChoice: { type: "required" } });
    },
    async wrapStream({ doStream, params: given, model }) {
      const waiting = pending.get(given.prompt);
      if (waiting) {
        return streamAlongside({ doStream, model, params: given, plan: waiting });
      }
      const params = given;
      const policy = policyFromParams(params);
      if (!policy.shouldRequire) {
        return doStream();
      }
      // Held only until it calls a tool, which is nearly always the first thing it does.
      const first = await holdUntilToolCall(await doStream());
      if (first.called || first.failed) {
        return first.result;
      }
      return model.doStream({ ...params, toolChoice: { type: "required" } });
    },
  };
}

function withPlan(params: LanguageModelV4CallOptions, plan: ClassifyToolPlan): LanguageModelV4CallOptions {
  return { ...params, prompt: injectToolCategoriesContext(params.prompt, plan.categories, plan.intents) };
}

// Longest a finished answer waits for the plan.
const PLAN_GRACE_MS = 1_500;

// The answer is generated while the plan is made, and held until it's known. Nearly always it's then
// let through as it is; only when something had to be logged or saved and wasn't is it asked for again. Once it calls a tool
// it's doing something, and the next step has the plan.
async function streamAlongside(input: {
  doStream: () => PromiseLike<LanguageModelV4StreamResult>;
  model: { doStream: (params: LanguageModelV4CallOptions) => PromiseLike<LanguageModelV4StreamResult> };
  params: LanguageModelV4CallOptions;
  plan: Promise<ClassifyToolPlan>;
}): Promise<LanguageModelV4StreamResult> {
  const first = await input.doStream();
  const reader = first.stream.getReader();
  const held: LanguageModelV4StreamPart[] = [];
  let ended = false;
  let failure: unknown;
  let decided = false;
  // Reading ahead only until it's decided; after that whoever consumes the stream sets the pace.
  let acted: () => void = () => undefined;
  const acting = new Promise<null>((resolve) => {
    acted = () => resolve(null);
  });
  const readingAhead = (async () => {
    while (!decided) {
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        return;
      }
      held.push(value);
      if (value.type === "tool-call") acted();
    }
  })().catch((error: unknown) => {
    failure = error;
    ended = true;
  });
  const late = readingAhead.then(() => new Promise<null>((resolve) => setTimeout(() => resolve(null), PLAN_GRACE_MS).unref?.()));
  const plan = await Promise.race([input.plan, acting, late]);
  const params = plan ? withPlan(input.params, plan) : input.params;
  const policy = policyFromParams(params);
  if (plan && policy.shouldRequire) {
    // Until it either calls a tool, which is doing something, or ends having only written.
    await Promise.race([readingAhead, acting]);
    if (failure === undefined && shouldRetryRequiredTools({ ...policy, toolNames: toolNamesFromStreamParts(held) })) {
      return input.model.doStream({ ...params, toolChoice: { type: "required" } });
    }
  }
  decided = true;
  return {
    ...first,
    stream: new ReadableStream({
      async pull(controller) {
        // A read already under way lands in what's held.
        if (held.length === 0 && !ended) await readingAhead;
        const part = held.shift();
        if (part !== undefined) {
          controller.enqueue(part);
          return;
        }
        if (failure !== undefined) {
          controller.error(failure);
          return;
        }
        if (ended) {
          controller.close();
          return;
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    }),
  };
}

function isUnclassified(
  prompt: LanguageModelV4Prompt,
  classify: ClassifyToolCategories | undefined,
  classified: ReadonlyMap<string, ClassifyToolPlan>,
): boolean {
  const key = lastUserText(prompt);
  return classify !== undefined && key.length > 0 && categoriesFromPrompt(prompt) === null && !classified.has(key);
}

export const requireWriteToolsMiddleware = createRequireWriteToolsMiddleware();

function policyFromParams(params: LanguageModelV4CallOptions) {
  const categories = categoriesFromPrompt(params.prompt) ?? ["none"];
  return writeToolPolicy({ categories, params });
}

function asClassifyPlan(value: readonly ToolCategory[] | ClassifyToolPlan): ClassifyToolPlan {
  if ("categories" in value) {
    return value;
  }
  return { categories: value };
}

async function resolveCategories(
  prompt: LanguageModelV4Prompt,
  classify: ClassifyToolCategories | undefined,
  classified: Map<string, ClassifyToolPlan>,
): Promise<ClassifyToolPlan> {
  const tagged = categoriesFromPrompt(prompt);
  if (tagged !== null) {
    return { categories: tagged };
  }
  const key = lastUserText(prompt);
  // A photo with no words has nothing to classify.
  if (key.length === 0) {
    return { categories: ["none"] };
  }
  const cached = classified.get(key);
  if (cached !== undefined) {
    return cached;
  }
  let next: ClassifyToolPlan;
  if (classify === undefined) {
    next = { categories: ["none"] };
  } else {
    try {
      next = asClassifyPlan(await classify({ text: lastUserText(prompt) }));
    } catch {
      next = { categories: ["none"] };
    }
  }
  if (classified.size >= 64) {
    const oldest = classified.keys().next().value;
    if (oldest !== undefined) {
      classified.delete(oldest);
    }
  }
  classified.set(key, next);
  return next;
}

// Reads a stream until its first tool call or its end, then gives back the same stream.
async function holdUntilToolCall(
  first: LanguageModelV4StreamResult,
): Promise<{ called: boolean; failed: boolean; result: LanguageModelV4StreamResult }> {
  const reader = first.stream.getReader();
  const held: LanguageModelV4StreamPart[] = [];
  let ended = false;
  let failure: unknown;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        break;
      }
      held.push(value);
      if (value.type === "tool-call") break;
    }
  } catch (error) {
    failure = error;
  }
  const called = held.some((part) => part.type === "tool-call");
  const failed = failure !== undefined;
  if (!called && !failed) {
    // Asked again: this one is thrown away.
    reader.releaseLock();
    return { called, failed, result: first };
  }
  return {
    called,
    failed,
    result: {
      ...first,
      stream: new ReadableStream({
        async pull(controller) {
          const part = held.shift();
          if (part !== undefined) {
            controller.enqueue(part);
            return;
          }
          if (failed) {
            controller.error(failure);
            return;
          }
          if (ended) {
            controller.close();
            return;
          }
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        },
        cancel: (reason) => reader.cancel(reason),
      }),
    },
  };
}
