import { expect, test } from "bun:test"
import { jitteredRetryMs } from "./retry-jitter"

test("retries spread across the upper half of each exponential window", () => {
  for (const cap of [750, 1500, 3000, 5000, 60000]) {
    expect(jitteredRetryMs(cap, () => 0)).toBe(cap / 2)
    expect(jitteredRetryMs(cap, () => 0.5)).toBe(Math.ceil(cap * 0.75))
    expect(jitteredRetryMs(cap, () => 0.999999)).toBe(cap)
  }
})
