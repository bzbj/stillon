import { windowsStorageRoot } from "../windows-storage"
import os from "node:os"
import path from "node:path"
import type { ServiceLaunchSpec } from "../service/types"

export type UpdatePlatform = "darwin" | "win32"
export type UpdateArchitecture = "x64" | "arm64"
export type UpdatePhase = "queued" | "preparing" | "prepared" | "waiting-for-idle" | "pausing" | "backing-up"
  | "starting" | "verifying" | "rolling-back" | "recovery-required" | "succeeded" | "rolled-back" | "failed"

export interface UpdateDeployment {
  /** Absent on legacy installations with an OS-scheduled update task. */
  controllerUpdates?: true
  macosDailyUpdater?: true
  schema: 1
  platform: UpdatePlatform
  architecture: UpdateArchitecture
  launch: ServiceLaunchSpec
  port: number
  root: string
  controller: string
  dataRoot: string
}

export interface UpdateState {
  id: string
  phase: UpdatePhase
  targetTag: string
  prepareOnly: boolean
  interruptWork?: boolean
  requirePrepared?: boolean
  oldRuntime: string
  newRuntime: string
  updatedAt: string
  error?: string
  recoveryError?: string
  /** Native idle wait requested for this transaction. */
  idleWaitSeconds?: number
  idleWaitStartedAt?: string
  idleDeadline?: string
  idleWaitError?: string
  idleReason?: "conversation" | "maintenance" | "work"
  deferred?: boolean
  reuseProfile?: boolean
  /** Until this is accepted the new app may only run in a disposable home. */
  isolatedActivation?: boolean
  profileAccepted?: boolean
  backupBatch?: string
  backupReady?: boolean
  dataExisted?: boolean
  newMayHaveStarted?: boolean
  dataRestored?: boolean
}

export interface UpdateControl {
  /** Explicit activation or verified repair. Survives a controller restart. */
  attempt?: string
  validationId?: string
  pauseRequest?: string
  runtime: string
  paused: boolean
  interruptWork?: boolean
}

export interface UpdateLease { port: number; token: string }
export interface UpdateRunnerStatus {
  supportsInterrupt?: boolean
  validationId?: string
  pauseRefused?: boolean
  pauseRequest?: string
  restart?: { attempt?: string; failures: number; after: number; blocked: boolean }
  runtime: string
  stopped: boolean
  instance: string
  secret: string
  error?: string
}

export const FINISHED_PHASES = new Set<UpdatePhase>(["prepared", "succeeded", "rolled-back", "failed"])
export const MIN_IDLE_WAIT_SECONDS = 5
export const MAX_IDLE_WAIT_SECONDS = 12 * 60 * 60
export const SWITCH_PHASES = new Set<UpdatePhase>(["pausing", "backing-up", "starting", "verifying", "rolling-back", "recovery-required"])
export const UPDATE_PHASES = new Set<UpdatePhase>([...FINISHED_PHASES, ...SWITCH_PHASES, "queued", "preparing", "waiting-for-idle"])
export const SETUP_SWITCH_PHASES = new Set(["installing", "verifying", "restoring", "recovery-required"])
export const UPDATE_REPOSITORY = "https://github.com/bzbj/stillon.git"

export function updateTarget(platform = process.platform, architecture = process.arch) {
  if (platform !== "darwin" && platform !== "win32") {
    throw new Error("Managed source updates currently support macOS and Windows. Use the source-upgrade prompt for this platform.")
  }
  if (architecture !== "x64" && architecture !== "arm64") {
    throw new Error(`Managed updates do not support this Bun architecture: ${architecture}`)
  }
  // Install with this same Bun executable. An x64 Bun under emulation must keep
  // x64 native dependencies; host marketing names (including Surface) are irrelevant.
  return { platform, architecture }
}

export function updateRoot(platform = process.platform, home = os.homedir(), localAppData = process.env.LOCALAPPDATA) {
  if (platform === "win32") {
    return path.win32.join(windowsStorageRoot(home) ?? path.win32.join(localAppData || path.win32.join(home, "AppData", "Local"), "StillOn"), "ManagedUpdates")
  }
  return path.posix.join(home, "Library", "Application Support", "StillOn", "ManagedUpdates")
}

export { desktopTag, newerRelease, releaseTag } from "./version"

export async function desktopTransitionPending(root: string) {
  const { exists, json } = await import("./files")
  const file = path.join(root, "desktop-transition.json")
  return await exists(file) && !new Set(["succeeded", "rolled-back", "failed"]).has((await json<{ phase: string }>(file)).phase)
}
