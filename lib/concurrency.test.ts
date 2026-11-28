import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { concurrencyLimit } from "./concurrency.ts";

describe("concurrencyLimit", () => {
  it("never runs more than the limit at once, and runs every task", async () => {
    const limit = concurrencyLimit(3);
    let running = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        limit(async () => {
          running += 1;
          peak = Math.max(peak, running);
          await new Promise((resolve) => setTimeout(resolve, 2));
          running -= 1;
          return index;
        }),
      ),
    );
    assert.equal(peak, 3);
    assert.deepEqual(results, Array.from({ length: 20 }, (_, index) => index));
  });

  it("frees its slot when a task fails", async () => {
    const limit = concurrencyLimit(1);
    await assert.rejects(limit(() => Promise.reject(new Error("no"))));
    assert.equal(await limit(async () => "next"), "next");
  });
});
