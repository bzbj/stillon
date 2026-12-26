import type { UpdateControl, UpdateRunnerStatus } from "./model"

const delays = [1000, 2000, 4000]
export const STABLE_APPLICATION_MS = 30_000

/** Persist the budget with the existing runner identity, including across OS respawns. */
export function restartFor(status: UpdateRunnerStatus, control: UpdateControl) {
  if (status.runtime !== control.runtime || status.restart?.attempt !== control.attempt) return
  return status.restart
}

export function startupFailure(status: UpdateRunnerStatus, control: UpdateControl, reason: string, now = Date.now()): UpdateRunnerStatus {
  const failures = (restartFor(status, control)?.failures ?? 0) + 1
  const delay = delays[failures - 1]
  const blocked = delay === undefined || /\b(EADDRINUSE|EACCES|EPERM|ENOENT)\b|permission denied/i.test(reason)
  return { ...status, stopped: true, pauseRefused: undefined,
    error: blocked ? reason + ". Automatic restarts paused. Resolve the problem and reopen StillOn to retry." : undefined,
    restart: { attempt: control.attempt, failures, after: blocked ? 0 : now + delay, blocked } }
}
