// Something rejects with "fetch failed" when a function starts cold and nothing catches it, so Node
// exits (status 128), the request is retried and the next one starts cold too. A handler keeps the
// process going and logs what failed and where. Registered once per process, from the agent itself,
// since eve's session and workflow functions never run Next's instrumentation.
const REGISTERED = Symbol.for("btrme.crash-log");

export function logUnhandledRejections(): void {
  const host = globalThis as { [REGISTERED]?: boolean };
  if (host[REGISTERED] || typeof process === "undefined" || typeof process.on !== "function") return;
  host[REGISTERED] = true;
  process.on("unhandledRejection", reportRejection);
}

export function reportRejection(reason: unknown): void {
  console.error(JSON.stringify({ type: "unhandled-rejection", ...describe(reason) }));
}

function describe(reason: unknown): Record<string, unknown> {
  if (!(reason instanceof Error)) return { reason: String(reason) };
  const cause = reason.cause instanceof Error ? (reason.cause as Error & { address?: string; code?: string; hostname?: string }) : undefined;
  return {
    cause: cause ? { address: cause.address, code: cause.code, hostname: cause.hostname, message: cause.message } : undefined,
    message: reason.message,
    stack: reason.stack?.split("\n").slice(0, 12).join("\n"),
  };
}

logUnhandledRejections();
