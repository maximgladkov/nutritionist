import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { logUnhandledRejections, reportRejection } from "./crash-log.ts";

describe("logUnhandledRejections", () => {
  it("logs a rejection with its cause instead of letting the process exit, and registers once", () => {
    const before = process.listenerCount("unhandledRejection");
    logUnhandledRejections();
    logUnhandledRejections();
    assert.equal(process.listenerCount("unhandledRejection"), before);
    assert.ok(process.listeners("unhandledRejection").includes(reportRejection));
    const logged: string[] = [];
    const original = console.error;
    console.error = (line: string) => void logged.push(line);
    try {
      const failure = new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND", hostname: "x.example" }) });
      // What the handler does with a rejection nothing handled (a real one would fail this test).
      reportRejection(failure);
    } finally {
      console.error = original;
    }
    const line = JSON.parse(logged.find((entry) => entry.includes("unhandled-rejection")) ?? "{}");
    assert.equal(line.message, "fetch failed");
    assert.deepEqual(line.cause, { code: "ENOTFOUND", hostname: "x.example", message: "getaddrinfo ENOTFOUND" });
  });
});
