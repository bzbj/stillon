import { retireSupersededPackages } from "../updater/retention"
import { profileHome } from "../windows-storage"
import { refreshCliEnvironment } from "../cli-environment"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { exists, json } from "./files"
import { runServerController } from "./control"
import { claimRequest, realUpdateEffects, UpdateEngine, type UpdateEffects } from "./engine"
import { SETUP_WORKER, retireInstaller } from "./native"
import { FINISHED_PHASES, desktopTransitionPending, updateTarget, type UpdateDeployment, type UpdateState } from "./model"
import { withWorkerLease } from "./lease"
export { withWorkerLease } from "./lease"
import { realSetupEffects, runSetupTransaction, type SetupEffects, type SetupState } from "./setup"

export async function worker(deployment: UpdateDeployment, effects: {
  setup?: (setup: SetupState) => SetupEffects
  update?: UpdateEffects
} = {}) {
  if (await desktopTransitionPending(deployment.root)) return
  return withWorkerLease(deployment, async () => {
    if (await desktopTransitionPending(deployment.root)) return
    const root = deployment.root
    if (await exists(path.join(root, "setup.json"))) {
      const setup = await json<SetupState>(path.join(root, "setup.json"))
      if (setup.phase === "recovery-required" && await exists(path.join(root, "desktop.json"))) return
      if (!await runSetupTransaction(deployment, effects.setup?.(setup) ?? realSetupEffects(deployment, setup.registration))) return
    }
    await claimRequest(deployment)
    if (await exists(path.join(root, "state.json"))) {
      const engine = new UpdateEngine(deployment, effects.update ?? realUpdateEffects(deployment))
      await engine.execute()
      await retireSupersededPackages(root, engine.state)
    }
  })
}

// Only check for new requests once the startup journal has settled. An idle
// controller never takes the transaction lease or starts a second process.
export function controllerUpdates(deployment: UpdateDeployment, execute = worker) {
  const root = deployment.root
  let active = false
  let inspectJournal = true
  let retryAt = 0
  async function advance() {
    if (!inspectJournal && !await exists(path.join(root, "request.json"))) return
    if (await desktopTransitionPending(root)) return
    const setup = path.join(root, "setup.json")
    if (await exists(setup) && (await json<SetupState>(setup)).phase !== "enabled") return
    const state = path.join(root, "state.json")
    if (!await exists(path.join(root, "request.json")) &&
        (!await exists(state) || FINISHED_PHASES.has((await json<UpdateState>(state)).phase))) {
      inspectJournal = false
      return
    }
    inspectJournal = true
    // A program-only switch keeps this process alive. Use the new program
    // selection for future work, and never act for a replacement controller.
    const current = await json<UpdateDeployment>(path.join(root, "deployment.json"))
    if (current.root !== root || current.controller !== deployment.controller || !current.controllerUpdates) return
    await execute(current)
  }
  return () => {
    if (active || Date.now() < retryAt) return
    active = true
    void advance().catch(error => {
      console.error("Controller update failed", error)
      retryAt = Date.now() + 60_000
    }).finally(() => { active = false })
  }
}

async function finishInstallation(deployment: UpdateDeployment) {
  const file = path.join(deployment.root, "setup.json")
  let finished = false
  await withWorkerLease(deployment, async () => {
    const setup = await json<SetupState>(file)
    // A failed restore stays parked until a verified, explicit desktop retry.
    if (setup.phase === "recovery-required" && await exists(path.join(deployment.root, "desktop.json"))) return
    await runSetupTransaction(deployment, realSetupEffects(deployment, setup.registration))
    finished = ["enabled", "restored", "failed"].includes((await json<SetupState>(file)).phase)
  })
  if (finished) await retireInstaller(deployment, SETUP_WORKER)
}

export async function controllerMain(args = process.argv.slice(2)) {
  if (process.env.STILLON_REFRESH_PATH === "1") {
    process.env.PATH = (await refreshCliEnvironment()).PATH
  }
  const [mode, root] = args
  if (!root) throw new Error("Missing managed update directory.")
  if (mode === "desktop-worker") {
    const { runDesktopTransitionWorker } = await import("../distribution/transition")
    return runDesktopTransitionWorker(root)
  }
  const deployment = await json<UpdateDeployment>(path.join(root, "deployment.json"))
  const target = updateTarget()
  if (deployment.platform !== target.platform || deployment.architecture !== target.architecture) {
    throw new Error("Use the same platform and Bun architecture as this managed installation.")
  }
  if (target.platform === "win32" && deployment.dataRoot !== path.join(profileHome(deployment.launch.homeDirectory), ".stillon")) {
    throw new Error("StillOn data location changed. Restore the original drive before restarting.")
  }
  if (mode === "worker") return worker(deployment)
  if (mode === "setup-worker") return finishInstallation(deployment)
  if (mode === "serve") return runServerController(deployment, deployment.controllerUpdates ? controllerUpdates(deployment) : undefined)
  if (mode === "app") {
    const [, , runtime, instance, secret, verifying] = args
    if (!runtime || !instance || !secret) throw new Error("Missing application instance identity.")
    // The disposable deployment has its own root. A real deployment can
    // never open an unaccepted candidate after a crash or partial handover.
    const stateFile = path.join(root, "state.json")
    if (await exists(stateFile)) {
      const state = await json<UpdateState>(stateFile)
      if (state.isolatedActivation && state.newRuntime === runtime && !state.profileAccepted)
        throw new Error("The isolated StillOn check has not finished.")
    }
    process.env.HOME = deployment.launch.homeDirectory
    process.env.USERPROFILE = deployment.launch.homeDirectory
    process.env.STILLON_RUNTIME_PROFILE = "prod"
    process.env.STILLON_UPDATE_INSTANCE = instance
    process.env.STILLON_UPDATE_SECRET = secret
    process.env.STILLON_UPDATE_VERIFYING = verifying
    if (process.env.STILLON_UPDATE_PROBE === "1") setTimeout(() => process.exit(1), 90_000).unref()
    const entrypoint = path.join(runtime, "bin", "stillon")
    const sourceEntry = path.join(deployment.launch.workingDirectory, "bin", "stillon")
    const index = deployment.launch.args.indexOf(sourceEntry)
    if (index < 0) throw new Error("Unrecognized StillOn CLI layout.")
    process.argv = [process.execPath, entrypoint, ...deployment.launch.args.slice(index + 1)]
    await import(pathToFileURL(entrypoint).href)
    return
  }
  throw new Error("Unknown updater controller mode.")
}

if (import.meta.main) await controllerMain()
