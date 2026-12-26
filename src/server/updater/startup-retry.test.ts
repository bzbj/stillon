import { expect, test } from "bun:test"
import { restartFor, startupFailure } from "./startup-retry"
import type { UpdateRunnerStatus } from "./model"

const active = { runtime:"old", paused:false }
const initial: UpdateRunnerStatus = { runtime:"old", instance:"original", secret:"test", stopped:false }

test("short-lived crashes use a durable finite budget per activation", () => {
  let status = initial
  for (const ms of [1000,2000,4000]) {
    status = startupFailure(status, active, "exited", 100)
    expect(status.restart?.after).toBe(ms + 100)
    expect(status.restart?.blocked).toBe(false)
  }
  const blocked = startupFailure(status, active, "exited", 5000)
  expect(restartFor(JSON.parse(JSON.stringify(blocked)), active)?.blocked).toBe(true)
  expect(restartFor(blocked, { ...active, runtime: "rollback" })).toBeUndefined()
  expect(restartFor(blocked, { ...active, attempt: "manual" })).toBeUndefined()
})

test("known startup conflicts stop immediately", () => {
  for (const reason of ["EADDRINUSE", "permission denied", "EPERM", "EACCES", "ENOENT"]) {
    const status = startupFailure(initial,active,reason)
    expect(status.restart?.blocked).toBe(true)
    expect(status.error).toContain(reason)
  }
})
