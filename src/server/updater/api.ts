import { onlinePreflight } from "../distribution/storage-preflight"
import path from "node:path"
import { APP_VERSION } from "../../shared/branding"
import type { ManagedUpdateStatus } from "../../shared/protocol"
import { releaseCheck } from "../distribution/release-check"
import { BUNDLE_FILE } from "../distribution/bundle"
import { enqueueUpdate } from "./engine"
import { atomicJson, exists, json } from "./files"
import { newerRelease, releaseTag, desktopTransitionPending, MAX_IDLE_WAIT_SECONDS, FINISHED_PHASES, updateRoot, type UpdateRunnerStatus, type UpdateControl, type UpdateDeployment, type UpdateState } from "./model"
import { wakeUpdateWorker } from "./native"

export interface ManagedUpdateApi {
  setAutoDownload?: (enabled: boolean) => Promise<ManagedUpdateStatus>
  read: (discover?: boolean) => Promise<ManagedUpdateStatus>
  request: (targetTag: string, prepareOnly?: boolean, interruptWork?: boolean) => Promise<ManagedUpdateStatus>
}

export function createManagedUpdateApi(runtime: string, root = updateRoot(), wake = wakeUpdateWorker, check = releaseCheck()): ManagedUpdateApi {
  // Older controllers are pinned outside the running release and have no capability endpoint.
  let worker: { file: string; supportsWait: boolean } | undefined
  async function supportsIdleWait(file: string) {
    if (worker?.file === file) return worker.supportsWait
    const controller = Bun.file(file)
    if (!await controller.exists()) return false
    const bundle = await controller.text()
    const supportsWait = bundle.includes("idleWaitStartedAt") && bundle.includes("waiting-for-idle")
    worker = { file, supportsWait }
    return supportsWait
  }
  async function configuredDeployment() {
    const file = path.join(root, "deployment.json")
    if (!await exists(file)) return null
    const setupFile = path.join(root, "setup.json")
    if (await exists(setupFile) && (await json<{ phase: string }>(setupFile)).phase !== "enabled") return null
    const deployment = await json<UpdateDeployment>(file)
    const control = await json<UpdateControl>(path.join(root, "control.json"))
    const normalize = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value)
    if (normalize(control.runtime) !== normalize(runtime)) return null
    return deployment
  }
  const preference = path.join(root, "download-preference.json")
  async function automatic() {
    if (!await exists(preference)) return true
    return (await json<{ enabled: boolean }>(preference)).enabled === true
  }
  let availableTag: string | undefined
  // Loopback and Connect all share this API. Join simultaneous confirmations
  // before the exclusive request file has even been flushed.
  let submitting: { tag: string; prepareOnly: boolean; interruptWork: boolean; result: Promise<ManagedUpdateStatus> } | undefined
  async function submit(tag: string, prepareOnly: boolean, interruptWork: boolean): Promise<ManagedUpdateStatus> {
    const deployment = await configuredDeployment()
    if (!deployment) throw new Error("This running instance is not configured for managed updates.")
    const status = await api.read()
    if (status.channel === "package" && !deployment.launch.args.includes("--no-open")) {
      throw new Error("This installation cannot restart silently. Update locally with the desktop installer.")
    }
    if (interruptWork && (prepareOnly || !status.immediateInstall)) throw new Error("Immediate installation is unavailable.")
    if (!status.deferredInstall) throw new Error("This controller does not support deferred installation.")
    if (status.channel === "package") {
      if (!newerRelease(tag, APP_VERSION)) return status
      if (status.busy && status.targetTag === tag && status.prepareOnly === prepareOnly) return status
      // Existing installations can still run a controller from a previous release.
      if (!prepareOnly && status.phase === "prepared" && status.targetTag === tag) await onlinePreflight(deployment)
    }
    await enqueueUpdate(deployment, tag, prepareOnly, prepareOnly || interruptWork ? undefined : MAX_IDLE_WAIT_SECONDS,
      !prepareOnly, interruptWork)
    await wake(deployment)
    return { ...status, message: undefined, downloadPercent: undefined, phase: "queued", targetTag: tag, prepareOnly, busy: true }
  }
  const api: ManagedUpdateApi = {
    async setAutoDownload(enabled) {
      const current = await api.read()
      if (typeof enabled !== "boolean" || !current.enabled || current.channel !== "package") throw new Error("Desktop updates unavailable.")
      await atomicJson(preference, { enabled })
      return api.read()
    },
    async read(discover = false) {
      const channel = await exists(path.join(runtime, BUNDLE_FILE)) ? "package" as const : "source" as const
      const deployment = await configuredDeployment()
      if (!deployment) return { enabled: false, channel, message: "One-time native service setup is required. Custom deployments can continue using installation analysis." }
      const file = path.join(root, "state.json")
      let state = await exists(file) ? await json<UpdateState>(file) : null
      if ((!state || FINISHED_PHASES.has(state.phase)) && await exists(path.join(root, "request.json"))) {
        try { state = await json<UpdateState>(path.join(root, "request.json")) } catch { /* The request is still being flushed. */ }
      }
      let downloadPercent: number | undefined
      if (state?.phase === "preparing") {
        const progress = path.join(root, "transactions", state.id, "download.json")
        if (await exists(progress)) downloadPercent = (await json<{ percent: number }>(progress)).percent
      }
      const deferredInstall = (channel !== "package" || deployment.launch.args.includes("--no-open")) && await supportsIdleWait(deployment.controller)
      const runner = path.join(root, "runner.json")
      const immediateInstall = channel === "package" && deferredInstall && await exists(runner)
        && (await json<UpdateRunnerStatus>(runner)).supportsInterrupt === true
      const pending = await desktopTransitionPending(root)
      if (!pending && discover && channel === "package" && deferredInstall && (!state || FINISHED_PHASES.has(state.phase))) {
        const tag = await check({ enabled: true, platform: deployment.platform, architecture: deployment.architecture })
        availableTag = tag && newerRelease(tag, APP_VERSION) ? tag : undefined
        // Re-read after network I/O. A different tab may have disabled downloads
        // or submitted a request. Never retry a failed version automatically.
        const current = await api.read()
        if (availableTag && current.autoDownload && !current.busy && current.targetTag !== availableTag &&
            !(current.phase === "prepared" && current.targetTag && newerRelease(current.targetTag, APP_VERSION))) {
          return api.request(availableTag, true)
        }
        return current
      }
      const autoDownload = channel === "package" ? await automatic() : undefined
      return { enabled: true, runningVersion: APP_VERSION, autoDownload, availableTag, immediateInstall, deferredInstall, downloadPercent, channel, platform: deployment.platform, architecture: deployment.architecture,
        busy: pending || !!(state && !FINISHED_PHASES.has(state.phase)),
        ...(pending ? { message: "Desktop installation in progress." } : state ? { phase: state.phase, targetTag: state.targetTag, prepareOnly: state.prepareOnly,
          message: [state.error, state.recoveryError ? `Recovery: ${state.recoveryError}` : null].filter(Boolean).join(" ") || undefined } : {}),
      }
    },
    async request(targetTag, prepareOnly, interruptWork = false) {
      if (typeof prepareOnly !== "boolean") throw new Error("Choose preparation or explicitly confirm installation.")
      const tag = releaseTag(targetTag)
      if (submitting) {
        if (submitting.tag === tag && submitting.prepareOnly === prepareOnly && submitting.interruptWork === interruptWork) return submitting.result
        throw new Error("Another update request is being submitted.")
      }
      submitting = { tag, prepareOnly, interruptWork, result: submit(tag, prepareOnly, interruptWork) }
      try { return await submitting.result } finally { submitting = undefined }
    },
  }
  return api
}
