import path from "node:path"
import type { ManagedUpdateStatus } from "../../shared/protocol"
import { BUNDLE_FILE } from "../distribution/bundle"
import { enqueueUpdate } from "./engine"
import { exists, json } from "./files"
import { desktopTransitionPending, MAX_IDLE_WAIT_SECONDS, FINISHED_PHASES, updateRoot, type UpdateControl, type UpdateDeployment, type UpdateState } from "./model"
import { wakeUpdateWorker } from "./native"

export interface ManagedUpdateApi {
  read: () => Promise<ManagedUpdateStatus>
  request: (targetTag: string, prepareOnly?: boolean) => Promise<ManagedUpdateStatus>
}

export function createManagedUpdateApi(runtime: string, root = updateRoot()): ManagedUpdateApi {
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
  const api: ManagedUpdateApi = {
    async read() {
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
      return { enabled: true, deferredInstall: await supportsIdleWait(deployment.controller), downloadPercent, channel, platform: deployment.platform, architecture: deployment.architecture,
        ...(state ? { phase: state.phase, targetTag: state.targetTag, prepareOnly: state.prepareOnly,
          busy: await desktopTransitionPending(root) || !FINISHED_PHASES.has(state.phase), message: [state.error, state.recoveryError ? `Recovery: ${state.recoveryError}` : null].filter(Boolean).join(" ") || undefined } : {}),
      }
    },
    async request(targetTag, prepareOnly = false) {
      const deployment = await configuredDeployment()
      if (!deployment) throw new Error("This running instance is not managed by the independent updater.")
      if (!await supportsIdleWait(deployment.controller)) throw new Error("This controller does not support deferred installation.")
      await enqueueUpdate(deployment, targetTag, prepareOnly, prepareOnly ? undefined : MAX_IDLE_WAIT_SECONDS, !prepareOnly && !await exists(path.join(runtime, BUNDLE_FILE)))
      await wakeUpdateWorker(deployment)
      return { enabled: true, deferredInstall: true, channel: await exists(path.join(runtime, BUNDLE_FILE)) ? "package" : "source", platform: deployment.platform, architecture: deployment.architecture,
        phase: "queued", targetTag, prepareOnly, busy: true }
    },
  }
  return api
}
