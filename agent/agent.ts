// First, so a rejection while the rest loads is logged rather than ending the process.
import "../lib/crash-log";
import { gateway, wrapLanguageModel } from "ai";
import { defineAgent } from "eve";
import { photosMiddleware } from "../lib/assistant/photos";
import { leanMiddleware } from "../lib/assistant/recent";
import { createRequireWriteToolsMiddleware } from "../lib/require-write-tools";
import { classifyToolCategories } from "../lib/telegram-ack";

// ASSISTANT_MODEL tries another Gateway model without a code change.
const MODEL_ID = process.env.ASSISTANT_MODEL?.trim() || "alibaba/qwen3.7-flash";

export default defineAgent({
  defaultTools: false,
  compaction: {
    threshold: 0.6,
  },
  model: wrapLanguageModel({
    middleware: [createRequireWriteToolsMiddleware({ classify: classifyToolCategories }), leanMiddleware, photosMiddleware],
    model: gateway(MODEL_ID),
    modelId: MODEL_ID,
  }),
  modelContextWindowTokens: 262_144,
  reasoning: "none",
});
