import { after } from "next/server";

import { flushAiAnalytics } from "@/lib/ai-analytics";
import { handleApiRequest } from "@/lib/api";

// Mobile and web clients share this versioned JSON API. Routing lives in lib/api so it can be
// exercised end to end in tests without Next.js.
export const dynamic = "force-dynamic";

// AI usage recorded during the request is sent once the response is out.
async function handle(request: Request): Promise<Response> {
  after(flushAiAnalytics);
  return handleApiRequest(request);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handleApiRequest;
