import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { getMacosServicePaths } from "../service/macos"
import { getWindowsServicePaths } from "../service/windows"
import { appStatus, leaseAlive, waitUntil } from "../updater/control"
import { startSetup } from "../updater/cli"
import { atomicJson, exists, json } from "../updater/files"
import { withWorkerLease } from "../updater/lease"
import { SETUP_SWITCH_PHASES, desktopTransitionPending, type UpdateControl, type UpdateDeployment } from "../updater/model"
import { verifyServiceRegistration, type ServiceRegistration } from "../updater/registration"
import { checkSetupReadiness, type SetupState } from "../updater/setup"
import { bunRelativePath, type RuntimeBundle } from "./bundle"
import { verifyControllerFiles } from "./controller-reuse"
import type { DesktopInstallation } from "./desktop"
import { DesktopIssue } from "./desktop-errors"
import { checkTaskRetry, requireFreePort, startVerifiedService } from "./desktop-state"
import { captureKnownServices } from "./transition"

const effects = {
  verify: verifyServiceRegistration,
  verifyManaged: captureKnownServices,
  controller: verifyControllerFiles,
  start: startVerifiedService,
  status: appStatus,
  ready: checkSetupReadiness,
  schedule: startSetup,
}

function validateOriginal(d: UpdateDeployment, control: UpdateControl, registration: ServiceRegistration) {
  const { launch } = registration
  const file = d.platform === "darwin" ? getMacosServicePaths(launch.homeDirectory).plistPath : getWindowsServicePaths(launch).taskXml
  const args = [path.join(control.runtime, "bin", "stillon"), "--no-open", "--strict-port", "--port", String(d.port), "--host", "127.0.0.1"]
  if (d.schema !== 1 || !d.controllerUpdates || registration.platform !== d.platform || registration.serviceFile !== file ||
      launch.homeDirectory !== d.launch.homeDirectory || launch.workingDirectory !== control.runtime ||
      d.launch.workingDirectory !== control.runtime || launch.executable !== path.join(control.runtime, bunRelativePath(d.platform)) ||
      launch.environmentFile || d.launch.environmentFile || !isDeepStrictEqual(launch.args, args) || !isDeepStrictEqual(d.launch.args, args) ||
      control.paused || control.validationId || (d.platform === "win32" && !registration.windowsCommand))
    throw Error("The original desktop service could not be identified. No service was replaced.")
}

/** Resume the already rehearsed desktop setup. Never create a second service
 * or controller to get around a failed or interrupted first registration. */
export async function retryDesktopSetup(d: UpdateDeployment, control: UpdateControl, active: RuntimeBundle,
  report: (text: string) => void, actions = effects) {
  const root = d.root
  const file = path.join(root, "setup.json")
  // At most one restoration and one adoption for each explicit launch.
  for (let pass = 0; pass < 2; pass++) {
    let restore = false
    let queued: SetupState | undefined
    await withWorkerLease(d, async () => {
      const current = await json<SetupState>(file)
      if (current.phase === "enabled") return
      const marker = await json<DesktopInstallation>(path.join(root, "desktop.json"))
      if (marker.schema !== 1 || marker.runtime !== control.runtime || marker.phase !== "staged" ||
          !isDeepStrictEqual(await json(path.join(root, "control.json")), control) ||
          !isDeepStrictEqual(await json(path.join(root, "deployment.json")), d) || await desktopTransitionPending(root) ||
          await exists(path.join(root, "request.json")) || await exists(path.join(root, "state.json")) ||
          await exists(path.join(root, "desktop-receipt.json")))
        throw new DesktopIssue("recovery-required", "The first installation changed. Keep its recovery records and review the service settings.")
      const original = current.registration
      checkTaskRetry(original, await json<ServiceRegistration>(path.join(root, "service-registration.json")))
      validateOriginal(d, control, original)
      await actions.controller(d, active)
      restore = SETUP_SWITCH_PHASES.has(current.phase)
      if (restore) {
        report("Restoring the verified original service before resuming setup…")
        try { await actions.verify(original) }
        catch { await actions.verifyManaged(d) }
        const live = await actions.status(d)
        if (live) await actions.ready(d)
        else await requireFreePort(d.port)
      } else {
        if (!["queued", "prepared", "failed", "restored"].includes(current.phase)) throw Error("Unknown StillOn setup phase.")
        report("Resuming the verified StillOn service installation…")
        await actions.verify(original)
        if (!await actions.status(d)) {
          await requireFreePort(d.port)
          await actions.start(original)
          await waitUntil(async () => !!await actions.status(d), 30_000)
        }
        await actions.ready(d)
      }
      queued = { registration: original, updatedAt: new Date().toISOString(), phase: restore ? "restoring" : "queued" }
      await atomicJson(file, queued)
    }, { waitMs: 65_000, onWait: () => report("Waiting for the previous StillOn setup to finish…") })
    if (!queued) return
    // A surviving independent worker can claim the queue as we release it.
    if (!await leaseAlive(root) && isDeepStrictEqual(await json(file), queued)) await actions.schedule(d)
    await waitUntil(async () => {
      const current = await json<SetupState>(file)
      if (current.phase === "recovery-required") throw new DesktopIssue("recovery-required", current.error ?? "The original service could not be restored.")
      if (current.phase === "failed" || (!restore && current.phase === "restored"))
        throw new DesktopIssue(current.taskAccessBlocked ? "access-blocked" : "startup-blocked", current.error ?? "The previous service was kept.")
      return (current.phase === "enabled" || (restore && current.phase === "restored")) && !await leaseAlive(root)
    }, 120_000)
    if (!restore) return
  }
  throw new DesktopIssue("recovery-required", "The original service needs attention before setup can continue.")
}
