import path from "node:path"
import { runServiceCommand } from "../service"
import { json } from "../updater/files"
import { TRANSITION_FILE, type DesktopTransition } from "./transition"

export const DESKTOP_WAIT_MS = 15 * 60_000
export const DESKTOP_PROGRESS_PREFIX = "STILLON_DESKTOP_PROGRESS: "

// Machine-readable milestones are independent of translations and durations.
export function desktopStep(step: string) {
  if (process.platform === "win32") console.log(`STILLON_DESKTOP_STEP: ${step}`)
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
  "rolling-back": "Restoring the previous version and data...",
  "recovery-required": "Checking recovery status...",
}

export async function waitForDesktopTransition(root: string, options: {
  step?: (name: string) => void
  read?: () => Promise<Pick<DesktopTransition, "phase" | "error"> & { id?: string }>
  progress?: (message: string) => void
  now?: () => number
  sleep?: () => Promise<unknown>
  timeoutMs?: number
} = {}) {
  const now = options.now ?? Date.now
  const deadline = now() + (options.timeoutMs ?? DESKTOP_WAIT_MS)
  const progress = options.progress ?? desktopProgress
  let previous = ""
  while (true) {
    const state = await (options.read ?? (() => json<DesktopTransition>(path.join(root, TRANSITION_FILE))))()
    if (state.phase === "rolled-back") options.step?.("rolled-back")
    if (["failed", "rolled-back", "recovery-required"].includes(state.phase)) throw new Error(state.error ?? "Desktop migration needs recovery; your original installation and data have been kept.")
    if (state.phase === "succeeded") { progress("StillOn is ready."); return }
    let message = state.phase === "queued" ? "Waiting for the update worker..." : "Checking the update and preparing to switch..."
    if (state.phase === "switching" && state.id) {
      const detail = await json<{ id: string; phase: string }>(path.join(root, "state.json")).catch(() => null)
      if (detail?.id === state.id && Object.hasOwn(steps, detail.phase)) {
        message = steps[detail.phase]
        if (message !== previous) options.step?.(detail.phase)
      }
    }
    if (message !== previous) {
      progress(message)
      previous = message
    }
    if (now() >= deadline) throw new Error("StillOn is still updating in the background. Reopen StillOn to check its progress; do not reinstall while the update is running.")
    await (options.sleep ?? (() => Bun.sleep(250)))()
  }
}
