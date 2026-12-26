import { ACTIVE_CHAT_MESSAGE } from "./app-control"
import { activationProbe, probeEnvironment } from "./probe"
import { applicationFailure, captureApplicationStderr, recordApplicationExit } from "./startup-diagnostics"
import { restartFor, startupFailure, STABLE_APPLICATION_MS } from "./startup-retry"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { atomicJson, exists, json } from "./files"
import { SETUP_SWITCH_PHASES, SWITCH_PHASES, UPDATE_PHASES, type UpdateControl, type UpdateDeployment, type UpdateLease, type UpdateRunnerStatus, type UpdateState } from "./model"
import { stopOrphanedApp } from "./processes"
import { runtimeExecutable } from "../distribution/bundle"

export async function localFetch(url: string, init: RequestInit = {}) {
  const options = { ...init, redirect: "error" as const, proxy: null, signal: AbortSignal.timeout(3_000) }
  return fetch(url, options)
}

export async function leaseAlive(root: string) {
  try {
    const lease = await json<UpdateLease>(path.join(root, "lease.json"))
    if (!Number.isInteger(lease.port) || lease.port < 1 || lease.port > 65535) return false
    const response = await localFetch(`http://127.0.0.1:${lease.port}/lease`, { headers: { Authorization: `Bearer ${lease.token}` } })
    return response.ok && (await response.text()) === lease.token
  } catch { return false }
}

export async function launchAllowed(root: string) {
  try {
    if (await exists(path.join(root, "setup.json"))) {
      const setup = await json<{ phase: string }>(path.join(root, "setup.json"))
      if (setup.phase !== "enabled" && (!SETUP_SWITCH_PHASES.has(setup.phase) || !await leaseAlive(root))) return false
    }
    if (!await exists(path.join(root, "state.json"))) return true
    const state = await json<UpdateState>(path.join(root, "state.json"))
    if (!state || !UPDATE_PHASES.has(state.phase)) return false
    return !SWITCH_PHASES.has(state.phase) || await leaseAlive(root)
  } catch { return false }
}

async function verificationPending(root: string) {
  if (await exists(path.join(root, "setup.json")) && (await json<{ phase: string }>(path.join(root, "setup.json"))).phase !== "enabled") return true
  return await exists(path.join(root, "state.json")) && SWITCH_PHASES.has((await json<UpdateState>(path.join(root, "state.json"))).phase)
}

export async function appStatus(deployment: UpdateDeployment) {
  try {
    const response = await localFetch(`http://127.0.0.1:${deployment.port}/health`)
    if (!response.ok) return null
    return await response.json() as { ok: boolean; port: number; updateInstance?: string; updateProtocol?: number; updateReady?: boolean; version?: string }
  } catch { return null }
}

export class UpdateBusyError extends Error {
  constructor(message = "Finish active agent turns and close embedded terminals before updating.",
    readonly reason: UpdateState["idleReason"] = "work") {
    super(message)
    this.name = "UpdateBusyError"
  }
}

export async function appCommand(deployment: UpdateDeployment, secret: string, command: "pause" | "resume" | "check", interruptWork = false) {
  const response = await localFetch(`http://127.0.0.1:${deployment.port}/_stillon/update/${command}`, {
    method: "POST", headers: { Authorization: `Bearer ${secret}`, ...(interruptWork ? { "x-stillon-interrupt-work": "1" } : {}) },
  })
  if (interruptWork && response.status === 409) {
    const body = await response.json().catch(() => null)
    if (body?.reasons?.includes("active-conversation")) throw new UpdateBusyError(ACTIVE_CHAT_MESSAGE, "conversation")
    if (body?.reasons?.includes("maintenance")) throw new UpdateBusyError("StillOn maintenance is in progress. Try again when it finishes.", "maintenance")
  }
  if (!response.ok) throw response.status === 409
    ? new UpdateBusyError()
    : new Error("The managed server did not acknowledge the update controller.")
}

/** True only when the authenticated native controller reports no active work. */
export async function appIdle(deployment: UpdateDeployment, secret: string) {
  try { await appCommand(deployment, secret, "check"); return true }
  catch (error) { if (error instanceof UpdateBusyError) return false; throw error }
}

export async function waitUntil(test: () => Promise<boolean>, timeout = 60_000, interval = 250) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await test()) return
    await Bun.sleep(Math.min(interval, Math.max(1, deadline - Date.now())))
  }
  throw new Error("Timed out waiting for the managed server.")
}

export async function runServerController(deployment: UpdateDeployment, advanceUpdates?: () => void) {
  const root = deployment.root
  const statusFile = path.join(root, "runner.json")
  let child: ReturnType<typeof Bun.spawn> | null = null
  let stderr: ReturnType<typeof captureApplicationStderr> | undefined
  let last: UpdateRunnerStatus = await exists(statusFile)
    ? await json<UpdateRunnerStatus>(statusFile)
    : { runtime: "", stopped: true, instance: "", secret: "" }

  // A prior controller may have died while its application child survived.
  // Only the saved unguessable instance can authorize shutdown; never kill a PID
  // merely because it occupies the configured port.
  let reconcile = true
  let healthySince: number | undefined
  async function reconcilePrevious(control: UpdateControl) {
    const orphan = await appStatus(deployment)
    if (orphan) {
      if (!last.instance || orphan.updateInstance !== last.instance) {
        // Remain alive so launchd/Task Scheduler cannot turn a foreign listener
        // into a controller crash loop. Do not send it the shutdown credential.
        last = startupFailure({ ...last, runtime: control.runtime }, control, "EADDRINUSE: another process owns the StillOn port")
        await atomicJson(statusFile, last)
        return false
      }
      await appCommand(deployment, last.secret, "pause")
      await waitUntil(async () => !await appStatus(deployment))
    }
    if (last.secret && last.instance) await stopOrphanedApp(deployment, last)
    last.stopped = true
    await atomicJson(statusFile, last)
    return true
  }

  async function stopApp(interruptWork: boolean) {
    const live = await appStatus(deployment)
    if (live) {
      if (live.updateInstance !== last.instance) throw new Error("The server instance changed unexpectedly.")
      await appCommand(deployment, last.secret, "pause", interruptWork)
      await waitUntil(async () => !await appStatus(deployment), 60_000, 100)
    }
    if (child) {
      if (!live && child.exitCode === null) child.kill()
      const stopped = await Promise.race([child.exited.then(() => true), Bun.sleep(5_000).then(() => false)])
      if (!stopped) {
        // Shutdown was acknowledged above. A lingering child must not prevent
        // the stopped-data backup; revalidate its managed identity before kill.
        await stopOrphanedApp(deployment, last, { force: true })
        await Promise.race([child.exited, Bun.sleep(5_000).then(() => { throw new Error("The identified application process did not exit after forced shutdown.") })])
      }
      await stderr?.finish()
      stderr = undefined
      child = null
    }
    if (last.secret && last.instance) await stopOrphanedApp(deployment, last)
    healthySince = undefined
    last = { ...last, stopped: true, error: undefined, pauseRefused: undefined, restart: undefined }
    await atomicJson(statusFile, last)
  }

  for (;;) {
    let pauseRequest: string | undefined
    let switching = false
    try {
      const control = await json<UpdateControl>(path.join(root, "control.json"))
      pauseRequest = control.paused ? control.pauseRequest : undefined
      const permitted = await launchAllowed(root)
      if (reconcile) {
        if (!control.paused && permitted && restartFor(last, control)?.blocked) {
          await Bun.sleep(1_000)
          continue
        }
        if (!await reconcilePrevious(control)) { await Bun.sleep(1_000); continue }
        reconcile = false
      }
      switching = control.paused || !!control.validationId
      if (control.paused || !permitted || (child && (last.runtime !== control.runtime || last.validationId !== control.validationId))) {
        if (child || !last.stopped || last.error || last.restart) {
          await stopApp(control.paused && control.interruptWork === true && last.runtime === control.runtime)
        }
      } else {
        if (child && (child.exitCode !== null || child.signalCode != null)) {
          await stderr?.finish()
          await recordApplicationExit(root, last.runtime, child.exitCode, stderr?.file)
          stderr = undefined
          child = null
          healthySince = undefined
          last = startupFailure(last, control, await applicationFailure(root, last.runtime) ?? "Application exited")
          await atomicJson(statusFile, last)
        }
        const retry = restartFor(last, control)
        if (!child && (retry?.blocked || (retry && retry.after > Date.now()))) {
          advanceUpdates?.()
          await Bun.sleep(1_000)
          continue
        }
        if (!child) {
          last = { supportsInterrupt: true, validationId: control.validationId, runtime: control.runtime, stopped: false, instance: randomUUID(), secret: randomUUID(), restart: retry }
          // Persist identity before spawn, so an interrupted spawn can be recovered.
          await atomicJson(statusFile, last)
          const envArgs = deployment.launch.environmentFile ? ["--env-file", deployment.launch.environmentFile] : ["--no-env-file"]
          let spawned
          try {
            const probe = control.validationId ? await activationProbe(deployment, control, last.instance) : undefined
            spawned = Bun.spawn([await runtimeExecutable(control.runtime, deployment.launch.executable), ...envArgs, deployment.controller, "app", probe?.root ?? root, control.runtime, last.instance, last.secret,
              probe || await verificationPending(root) ? "1" : "0"], {
              cwd: control.runtime, stdin: "ignore", stdout: "inherit", stderr: "pipe",
              env: probe ? probeEnvironment(probe.launch.homeDirectory) : { ...process.env, HOME: deployment.launch.homeDirectory, USERPROFILE: deployment.launch.homeDirectory,
                STILLON_RUNTIME_PROFILE: "prod" },
            })
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            last = startupFailure(last, control, "Unable to start StillOn" + (code ? " (" + code + ")" : ""))
            await atomicJson(statusFile, last)
            await Bun.sleep(1_000)
            continue
          }
          child = spawned
          stderr = captureApplicationStderr(root, last.instance, spawned.stderr)
          child.exited.catch(() => {})
        }
        // A verified child is still closed to user work until the transaction
        // commits. Keep the fast polling interval through this last handoff.
        if (child && !control.validationId) switching = await verificationPending(root)
        if (child && !switching) {
          const live = await appStatus(deployment)
          if (live?.updateInstance === last.instance) {
            await appCommand(deployment, last.secret, "resume")
            healthySince ??= Date.now()
            if (last.restart && Date.now() - healthySince >= STABLE_APPLICATION_MS) {
              last.restart = undefined
              await atomicJson(statusFile, last)
            }
          } else healthySince = undefined
        }
      }
      if (last.error) { last.error = undefined; last.pauseRefused = undefined; await atomicJson(statusFile, last) }
    } catch (error) {
      last.pauseRequest = pauseRequest
      last.pauseRefused = error instanceof UpdateBusyError || undefined
      last.error = error instanceof Error ? error.message : "Update controller failed."
      await atomicJson(statusFile, last)
    }
    // Never await an update here. Its pause/resume handshake needs this loop.
    advanceUpdates?.()
    await Bun.sleep(switching ? 100 : 1_000)
  }
}

export async function pauseManagedServer(deployment: UpdateDeployment, options: { restoreOnFailure?: boolean; interruptWork?: boolean } = {}) {
  const controlFile = path.join(deployment.root, "control.json")
  const control = await json<UpdateControl>(controlFile)
  const pauseRequest = randomUUID()
  await atomicJson(controlFile, { ...control, paused: true, pauseRequest, interruptWork: options.interruptWork || undefined })
  try {
    await waitUntil(async () => {
      const status = await json<UpdateRunnerStatus>(path.join(deployment.root, "runner.json"))
      if (status.stopped && !await appStatus(deployment)) return true
      if (status.error) {
        if (status.pauseRequest && status.pauseRequest !== pauseRequest) return false
        // Legacy controllers serialized busy errors as plain messages.
        if (options.restoreOnFailure && !status.stopped && status.runtime === control.runtime &&
            (status.pauseRefused || status.error === ACTIVE_CHAT_MESSAGE || status.error === new UpdateBusyError().message ||
              status.error === "StillOn maintenance is in progress. Try again when it finishes.") &&
            status.instance && (await appStatus(deployment))?.updateInstance === status.instance) throw new UpdateBusyError(status.error)
        throw new Error(status.error)
      }
      return false
    }, 60_000, 100)
  } catch (error) {
    // A check can race with a new user turn. Only the pre-switch pause may
    // restore the previous request; recovery must not unlock user work on
    // migrated data just because its pause failed.
    if (options.restoreOnFailure) {
      const current = await json<UpdateControl>(controlFile)
      if (current.pauseRequest !== pauseRequest || current.runtime !== control.runtime) throw new Error("The active service changed during pause.")
      await atomicJson(controlFile, control)
    }
    throw error
  }
}

export async function resumeManagedServer(deployment: UpdateDeployment, runtime: string, validationId?: string) {
  await atomicJson(path.join(deployment.root, "control.json"), { runtime, paused: false, attempt: randomUUID(), validationId })
}
