// Runs once when a Next server instance starts.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logUnhandledRejections } = await import("./lib/crash-log");
  logUnhandledRejections();
}
