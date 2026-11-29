// Runs once when a server instance starts.
export function register(): void {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Something rejects with "fetch failed" on cold starts and nothing catches it, so Node exits and
  // the next request starts cold again. With a handler the process keeps going, and the log says
  // what failed and where.
  process.on("unhandledRejection", (reason) => {
    console.error(JSON.stringify({ type: "unhandled-rejection", ...describe(reason) }));
  });
}

function describe(reason: unknown): Record<string, unknown> {
  if (!(reason instanceof Error)) return { reason: String(reason) };
  const cause = reason.cause instanceof Error ? reason.cause : undefined;
  const causeDetails = cause as (Error & { code?: string; hostname?: string; address?: string }) | undefined;
  return {
    cause: cause ? { address: causeDetails?.address, code: causeDetails?.code, hostname: causeDetails?.hostname, message: cause.message } : undefined,
    message: reason.message,
    stack: reason.stack?.split("\n").slice(0, 12).join("\n"),
  };
}
