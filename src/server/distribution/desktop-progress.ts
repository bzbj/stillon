import path from "node:path"
import { runServiceCommand } from "../service"
import type { UpdateState } from "../updater/model"
import { json } from "../updater/files"
import { workerActive } from "../updater/lease"
import { DesktopIssue } from "./desktop-errors"
import { TRANSITION_FILE, type DesktopTransition } from "./transition"

export const DESKTOP_WAIT_MS = 15 * 60_000
export const DESKTOP_PROGRESS_PREFIX = "STILLON_DESKTOP_PROGRESS: "

// Machine-readable milestones are independent of translations and durations.
export function desktopStep(step: string) {
  console.log(`STILLON_DESKTOP_STEP: ${step}`)
}

export function desktopProgress(message: string) {
  console.log(`${DESKTOP_PROGRESS_PREFIX}${message}`)
}

/** Opening a browser is a convenience after a healthy installation. */
export async function openDesktopBrowser(port: number, options: {
  platform?: NodeJS.Platform
  run?: typeof runServiceCommand
  warn?: (message: string) => void
} = {}) {
  const platform = options.platform ?? process.platform
  if (!options.run) desktopStep("browser")
  const url = `http://127.0.0.1:${port}`
  try {
    const result = await (options.run ?? runServiceCommand)(platform === "darwin" ? "/usr/bin/open" : "explorer.exe", [url])
    // Explorer hands URLs to the existing shell and can return 1 on success.
    if (!result.signal && (result.code === 0 || (platform === "win32" && result.code === 1))) return
  } catch { /* The service remains usable when a desktop handler is unavailable. */ }
  if (!options.run) desktopStep("manual")
  ;(options.warn ?? desktopProgress)(`StillOn is ready. Open ${url} in your browser.`)
}

const steps: Record<string, string> = {
  "waiting-for-idle": "Waiting for active tasks to finish...",
  pausing: "Pausing the previous service...",
  "backing-up": "Backing up local data. Larger workspaces take longer.",
  starting: "Starting the updated StillOn service...",
  verifying: "Checking that the updated service responds...",
  "rolling-back": "Restoring the previous version...",
  "recovery-required": "Checking recovery status...",
}

export async function waitForDesktopTransition(root: string, options: {
  step?: (name: string) => void
  announceReady?: boolean
  expectedId?: string
  previousFailureAt?: string
  resumeWorker?: () => Promise<void>
  workerPresent?: () => Promise<boolean>
  read?: () => Promise<Pick<DesktopTransition, "phase" | "error"> & { id?: string; updatedAt?: string; deferred?: boolean; reuseProfile?: boolean }>
  progress?: (message: string) => void
  now?: () => number
  sleep?: () => Promise<unknown>
  timeoutMs?: number
} = {}) {
  const now = options.now ?? Date.now
  const deadline = now() + (options.timeoutMs ?? DESKTOP_WAIT_MS)
  const progress = options.progress ?? desktopProgress
  let previous = ""
  let nextCheck = now() + 5_000
  let missingSince: number | undefined
  let woke = false
  while (true) {
    const state = await (options.read ?? (() => json<DesktopTransition>(path.join(root, TRANSITION_FILE))))()
    if (options.expectedId && state.id !== options.expectedId) throw new Error("The installation changed. Reopen StillOn to check the active version.")
    const resuming = state.phase === "recovery-required" && options.previousFailureAt !== undefined && state.updatedAt === options.previousFailureAt
    if (state.phase === "failed" && state.deferred) {
      options.step?.("postponed")
      progress("Upgrade postponed. StillOn is still running. Reopen the installer when you are ready.")
      return "postponed"
    }
    if (!resuming && ["rolled-back", "recovery-required", "failed"].includes(state.phase)) options.step?.(state.phase)
    if (!resuming && ["failed", "rolled-back", "recovery-required"].includes(state.phase)) throw new Error(state.error ?? "Desktop migration needs recovery; your original installation and data have been kept.")
    if (state.phase === "succeeded") {
      if (options.announceReady !== false) progress("StillOn is ready.")
      return
    }
    let message = resuming ? "Retrying recovery of the previous installation..." : state.phase === "queued" ? "Waiting for the update worker..." : "Checking the update and preparing to switch..."
    if (state.phase === "switching" && state.id) {
      const detail = await json<UpdateState>(path.join(root, "state.json")).catch(() => null)
      if (detail?.id === state.id && Object.hasOwn(steps, detail.phase)) {
        message = steps[detail.phase]
        let step: string = detail.phase
        if (detail.phase === "waiting-for-idle" && detail.idleReason && /^[a-f0-9-]{36}$/.test(state.id)) {
          step += " " + state.id
          message = detail.idleReason === "conversation"
            ? "Waiting for conversations with a spinner to finish. You can continue working or install later."
            : detail.idleReason === "maintenance"
            ? "Waiting for maintenance to finish. You can also install later."
            : "Waiting for active work. Finish tasks and close embedded terminals, or install later."
        } else if (detail.isolatedActivation && !detail.profileAccepted && ["starting", "verifying"].includes(detail.phase)) {
          message = "Checking the new service with temporary data..."
          step = "starting"
        } else if (detail.profileAccepted && detail.phase === "starting") {
          step = "verifying"
          message = "Opening the verified app with your existing workspace..."
        }
        if (message !== previous) options.step?.(step)
      }
    }
    if (message !== previous) {
      progress(message)
      previous = message
    }
    if (options.resumeWorker && options.expectedId && now() >= nextCheck) {
      const active = await (options.workerPresent?.() ?? workerActive(root))
      if (active) missingSince = undefined
      else {
        missingSince ??= now()
        if (now() - missingSince >= 10_000) {
          if (woke) throw new DesktopIssue("startup-blocked", "The installation worker did not respond. Check startup permissions and retry to resume the same installation.")
          woke = true
          missingSince = undefined
          await options.resumeWorker()
        }
      }
      nextCheck = now() + 2_500
    }
    if (now() >= deadline) {
      options.step?.("in-progress")
      throw new Error("StillOn is still updating in the background. Reopen StillOn to check its progress; do not reinstall while the update is running.")
    }
    await (options.sleep ?? (() => Bun.sleep(250)))()
  }
}
