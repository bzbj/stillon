// Equal jitter keeps a minimum pause while spreading retries below the backoff cap.
export function jitteredRetryMs(capMs: number, random = Math.random): number {
  return Math.ceil(capMs * (0.5 + random() / 2))
}
