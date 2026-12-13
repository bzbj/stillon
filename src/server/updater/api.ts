import path from "node:path"
import { APP_VERSION } from "../../shared/branding"
import type { ManagedUpdateStatus } from "../../shared/protocol"
import { releaseCheck } from "../distribution/release-check"
import { BUNDLE_FILE } from "../distribution/bundle"
import { enqueueUpdate } from "./engine"
import { exists, json } from "./files"
import { newerRelease, releaseTag, desktopTransitionPending, MAX_IDLE_WAIT_SECONDS, FINISHED_PHASES, updateRoot, type UpdateControl, type UpdateDeployment, type UpdateState } from "./model"
import { wakeUpdateWorker } from "./native"

export interface ManagedUpdateApi {
  read: (discover?: boolean) => Promise<ManagedUpdateStatus>
  request: (targetTag: string, prepareOnly?: boolean) => Promise<ManagedUpdateStatus>
}

export function createManagedUpdateApi(runtime: string, root = updateRoot(), wake = wakeUpdateWorker): ManagedUpdateApi {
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
  const check = releaseCheck()
  let availableTag: string | undefined
  // Loopback and Connect all share this API. Join simultaneous confirmations
  // before the exclusive request file has even been flushed.
  let submitting: { tag: string; prepareOnly: boolean; result: Promise<ManagedUpdateStatus> } | undefined
  async function submit(tag: string, prepareOnly: boolean): Promise<ManagedUpdateStatus> {
    const deployment = await configuredDeployment()
    if (!deployment) throw new Error("This running instance is not managed by the independent updater.")
    const status = await api.read()
    if (!status.deferredInstall) throw new Error("This controller does not support deferred installation.")
    if (status.channel === "package") {
      if (!newerRelease(tag, APP_VERSION)) return status
      if (status.busy && status.targetTag === tag && status.prepareOnly === prepareOnly) return status
    }
    await enqueueUpdate(deployment, tag, prepareOnly, prepareOnly ? undefined : MAX_IDLE_WAIT_SECONDS,
      !prepareOnly && status.channel !== "package")
    await wake(deployment)
    return { enabled: true, deferredInstall: true, channel: status.channel, runningVersion: APP_VERSION,
      platform: deployment.platform, architecture: deployment.architecture, phase: "queued", targetTag: tag, prepareOnly, busy: true }
  }
  const api: ManagedUpdateApi = {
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
      const deferredInstall = await supportsIdleWait(deployment.controller)
      if (discover && channel === "package" && deferredInstall && (!state || FINISHED_PHASES.has(state.phase))) {
        const tag = await check({ enabled: true, platform: deployment.platform, architecture: deployment.architecture })
        availableTag = tag && newerRelease(tag, APP_VERSION) ? tag : undefined
      }
      return { enabled: true, runningVersion: APP_VERSION, availableTag, deferredInstall, downloadPercent, channel, platform: deployment.platform, architecture: deployment.architecture,
        ...(state ? { phase: state.phase, targetTag: state.targetTag, prepareOnly: state.prepareOnly,
          busy: await desktopTransitionPending(root) || !FINISHED_PHASES.has(state.phase), message: [state.error, state.recoveryError ? `Recovery: ${state.recoveryError}` : null].filter(Boolean).join(" ") || undefined } : {}),
      }
    },
    async request(targetTag, prepareOnly = false) {
      const tag = releaseTag(targetTag)
      if (submitting) {
        if (submitting.tag === tag && submitting.prepareOnly === prepareOnly) return submitting.result
        throw new Error("Another update request is being submitted.")
      }
      submitting = { tag, prepareOnly, result: submit(tag, prepareOnly) }
      try { return await submitting.result } finally { submitting = undefined }
    },
  }
  return api
}
