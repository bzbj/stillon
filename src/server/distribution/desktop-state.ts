import { DesktopIssue } from "./desktop-errors"
import { isDeepStrictEqual } from "node:util"
import { randomUUID } from "node:crypto"
import { restartFor } from "../updater/startup-retry"
import { withWorkerLease } from "../updater/lease"
import { lstat, rename } from "node:fs/promises"
import { createServer } from "node:net"
import path from "node:path"
import { assertPlainDirectory, atomicJson, copyTree, exists, json } from "../updater/files"
import { FINISHED_PHASES, newerRelease, desktopTransitionPending, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "../updater/model"
import { appStatus, leaseAlive, waitUntil } from "../updater/control"
import { runServiceCommand } from "../service"
import { LAUNCH_AGENT_LABEL, getMacosServicePaths } from "../service/macos"
import { WINDOWS_TASK_NAME, getWindowsServicePaths, windowsWatchdogBlocked } from "../service/windows"
import { assertCommandSucceeded } from "../service/types"
import type { ServiceRegistration } from "../updater/registration"

export async function installKind(root: string) {
  const has = (name: string) => exists(path.join(root, name + ".json"))
  const desktop = await has("desktop")
  if (await has("deployment")) {
    if (desktop) return "desktop"
    if (await has("desktop-receipt")) return "incomplete"
    return "managed-source"
  }
  if (desktop) {
    const marker = await json<{phase:string}>(path.join(root,"desktop.json"))
    return marker.phase === "staged" ? "staged" : "incomplete"
  }
  if (await has("control") || await has("desktop-receipt") || await has("runner")) return "incomplete"
  return await has("service-registration") ? "registered-source" : "fresh"
}

// An HTTP health check cannot distinguish a free port from a silent TCP listener.
// The actual service must also bind strictly to catch races after this probe.
export async function requireFreePort(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid StillOn port")
  await new Promise<void>((resolve, reject) => {
    const probe = createServer(socket => socket.destroy())
    probe.once("error", (error: NodeJS.ErrnoException) => reject(new DesktopIssue(
      error.code === "EACCES" || error.code === "EPERM" ? "access-blocked" : "port-occupied",
      `Port ${port} is unavailable. Check which program is using it and retry. No process was stopped.`)))
    probe.listen({ host:"127.0.0.1", port, exclusive:true }, () => probe.close(() => resolve()))
  })
}

export function checkSourceRegistration(reg: ServiceRegistration, home: string, installed: string, incoming: string) {
  const {launch, platform} = reg
  const file = platform === "darwin" ? getMacosServicePaths(home).plistPath : getWindowsServicePaths(launch).taskXml
  if (reg.schema !== 1 || reg.platform !== process.platform || reg.serviceFile !== file ||
      launch.homeDirectory !== home || !path.isAbsolute(launch.workingDirectory) ||
      !launch.args.includes(path.join(launch.workingDirectory, "bin", "stillon")) ||
      !launch.args.includes("--strict-port") || launch.args.some(arg => arg === "--data-dir" || arg.startsWith("--data-dir="))) {
    throw new Error("Custom source service detected. Review its user, CLI path and data directory before migration.")
  }
  if (newerRelease(installed, incoming)) throw new Error("Use an installer at least as new as the source installation.")
}

export function requireDesktopBridge(current: string, incoming: string) {
  if (newerRelease("0.8.10.3", current) && newerRelease(incoming, "0.8.10.3")) {
    throw Error("Open StillOn 0.8.11 Preview 3 (0.8.10.3) once before this upgrade. Download it at https://stillon.cc/setup/preview-3/. The installed version has not been replaced.")
  }
}

/** A staged installation may predate both the controller and its control file. */
export function desktopUpgradeRequested(current: string, incoming: string, confirmed = false) {
  requireDesktopBridge(current, incoming)
  if (confirmed && newerRelease(current, incoming)) throw Error("This installer is older than the running StillOn. Download a newer installer.")
  const upgrade = newerRelease(incoming, current)
  if (upgrade && !confirmed) throw Error("Open this installer and confirm the upgrade to install the newer version.")
  return upgrade
}

export async function assertRepairIdle(root:string, ownLease = false) {
  if ((!ownLease && await leaseAlive(root)) || await exists(path.join(root, "request.json")) || await desktopTransitionPending(root) ||
      (await exists(path.join(root,"setup.json")) && (await json<{phase:string}>(path.join(root,"setup.json"))).phase !== "enabled") ||
      (await exists(path.join(root,"state.json")) && !FINISHED_PHASES.has((await json<UpdateState>(path.join(root,"state.json"))).phase))) {
    throw new Error("Finish the pending update or recovery before repairing StillOn.")
  }
}

export async function startRegisteredService(deployment: UpdateDeployment, reg: ServiceRegistration, run = runServiceCommand) {
  const {root, platform, controller, launch} = deployment
  const file = platform === "darwin" ? getMacosServicePaths(launch.homeDirectory).plistPath : getWindowsServicePaths(launch).taskXml
  if (reg.serviceFile !== file || reg.platform !== platform || reg.launch.workingDirectory !== root ||
      reg.launch.executable !== launch.executable || JSON.stringify(reg.launch.args) !== JSON.stringify([controller,"serve",root])) {
    throw new Error("The service registration does not match this installation. No changes were made.")
  }
  return startVerifiedService(reg, run)
}

/** Caller has already matched the on-disk service and native registration. */
export async function startVerifiedService(reg: ServiceRegistration, run = runServiceCommand) {
  if (reg.platform === "win32") {
    assertCommandSucceeded("Start StillOn", await run("schtasks.exe", ["/Run","/TN",WINDOWS_TASK_NAME]))
  } else {
    const domain = "gui/" + process.getuid!()
    const target = domain + "/" + LAUNCH_AGENT_LABEL
    const loaded = await run("/bin/launchctl", ["print", target])
    // Neither operation unloads or kills an existing service.
    const args = loaded.code === 0 ? ["kickstart",target] : ["bootstrap",domain,reg.serviceFile]
    assertCommandSucceeded("Start StillOn", await run("/bin/launchctl", args))
  }
}

function verifyListener(deployment: UpdateDeployment, control: UpdateControl, version: string | undefined,
  health: NonNullable<Awaited<ReturnType<typeof appStatus>>>, runner: UpdateRunnerStatus | null) {
  if (!health.ok || health.port !== deployment.port || (version && health.version !== version) ||
      !runner?.instance || health.updateInstance !== runner.instance || runner.stopped || runner.runtime !== control.runtime)
    throw new DesktopIssue("port-occupied", `Cannot confirm ownership of port ${deployment.port}. No service was replaced.`)
  return runner
}

/** Read-only, before hashing thousands of files. The worker repeats the checks
 * after staging and before pausing. A vacant port here never authorizes a stop. */
export async function checkDesktopListener(deployment: UpdateDeployment, control: UpdateControl, version: string) {
  if (control.paused || control.validationId || await leaseAlive(deployment.root)) return
  const live = await appStatus(deployment)
  if (!live) return requireFreePort(deployment.port)
  verifyListener(deployment, control, version, live,
    await json<UpdateRunnerStatus>(path.join(deployment.root, "runner.json")).catch(() => null))
}

export async function ensureDesktopReady(deployment:UpdateDeployment, control:UpdateControl, options:{
  receipt: () => Promise<ServiceRegistration>
  progress: (message:string) => void | Promise<void>
  status?: typeof appStatus
  start?: typeof startRegisteredService
  version?: string
  timeout?: number
}) {
  const {root,port} = deployment
  const status = options.status ?? appStatus
  async function inspect() {
    const health = await status(deployment)
    if (!health) return null
    const runner = verifyListener(deployment, control, options.version, health,
      await json<UpdateRunnerStatus>(path.join(root, "runner.json")).catch(() => null))
    if (control.paused || control.validationId || runner.validationId)
      throw new DesktopIssue("recovery-required", "Finish the pending recovery before opening StillOn.")
    // Another foreground may have exited just as the worker committed.
    // The controller can still be resuming the app. Never restart a live owner.
    if (health.updateReady === false) {
      await options.progress("Waiting for the verified workspace to become ready…")
      await waitUntil(async () => {
        const next = await status(deployment)
        if (!next) return false
        verifyListener(deployment, control, options.version, next, runner)
        return next.updateReady === true
      }, options.timeout ?? 5_000, 100).catch(error => {
        if (error instanceof DesktopIssue) throw error
        throw new DesktopIssue("startup-blocked", "The workspace is not ready. Reopen StillOn to check progress.")
      })
    }
    return runner
  }
  const live = await inspect()
  if (live) return live
  await assertRepairIdle(root)
  const current = await json<UpdateControl>(path.join(root,"control.json"))
  if (current.paused !== false || control.paused || current.runtime !== control.runtime || !deployment.launch.args.includes("--strict-port")) {
    throw new Error("The service is paused, changed or uses a custom port policy. Finish recovery before starting it.")
  }
  if (!await exists(deployment.dataRoot)) throw new Error("The original data folder is missing. Restore it before restarting StillOn.")
  await assertPlainDirectory(deployment.dataRoot)
  const receipt = await options.receipt()
  await requireFreePort(port)
  await assertRepairIdle(root)
  let started = false
  let startedAt = 0
  await withWorkerLease(deployment, async () => {
    await assertRepairIdle(root, true)
    const latest = await json<UpdateControl>(path.join(root,"control.json"))
    if (!isDeepStrictEqual(latest, control)) throw new Error("The active version changed during repair. Reopen StillOn.")
    options.progress("Repairing startup: starting the verified StillOn service without reinstalling…")
    startedAt = Date.now()
    await (options.start ?? startRegisteredService)(deployment,receipt)
    const runner = await json<UpdateRunnerStatus>(path.join(root, "runner.json")).catch(() => null)
    // A live controller deliberately remains parked after exhausting its retries.
    // Only a new, ownership-checked desktop launch may reset this same selection.
    if (runner && restartFor(runner, latest)?.blocked) {
      await requireFreePort(port)
      await atomicJson(path.join(root, "control.json"), { ...latest, attempt: randomUUID() })
    }
    started = true
  }, { waitMs: 32_000, onWait: () => options.progress("Waiting for the previous StillOn service to finish…") })
  if (!started) throw new Error("An update is still running. Reopen StillOn to check its progress.")
  let ready: UpdateRunnerStatus | null = null
  await waitUntil(async () => {
    ready = await inspect()
    if (ready) return true
    if (await windowsWatchdogBlocked(deployment.launch, startedAt))
      throw new DesktopIssue("startup-blocked", "The Windows task could not start StillOn. Check service.watchdog.log before retrying.")
    const runner = await json<UpdateRunnerStatus>(path.join(root, "runner.json")).catch(() => null)
    if (runner?.restart?.blocked && restartFor(runner, await json<UpdateControl>(path.join(root,"control.json")))?.blocked)
      throw new Error(runner.error ?? "Automatic restarts paused.")
    return false
  }, options.timeout ?? 60000).catch(error => {
    if (error instanceof DesktopIssue) throw error
    throw new DesktopIssue("startup-blocked", "Could not confirm the repaired service. Check startup logs and retry. " + error.message)
  })
  if (!ready) throw new Error("StillOn did not restart. Data was preserved.")
  return ready as UpdateRunnerStatus
}

// Never choose silently between a renamed legacy profile and the current one.
export async function preserveUnregisteredProfile(home:string, root:string, progress:(message:string)=>void) {
  const profile = await originalProfile(home)
  if (!profile) return
  const from = path.join(home,profile)
  if (!path.relative(from,root).startsWith(".."+path.sep)) throw new Error("Backup location must be outside the data directory.")
  progress("Existing local data found. Copying and verifying a separate backup before setup…")
  const to = path.join(root,"profile-backups",crypto.randomUUID())
  const files = await copyTree(from,path.join(to,"data"))
  await atomicJson(path.join(to,"manifest.json"),{directory:profile,files})
  return to
}

export async function originalProfile(home: string) {
  const locations = []
  for (const name of [".stillon",".kanna"]) {
    if (await exists(path.join(home,name))) locations.push(name)
  }
  if (locations.length > 1) throw new Error("Both .stillon and .kanna exist. Select the original profile before setup. Neither directory was changed.")
  return locations[0] ?? null
}

// The setup journal adds windowsCommand from the native XML. Compare the
// original registration fields that are also present in the on-disk record.
export function checkTaskRetry(original: ServiceRegistration, current: ServiceRegistration) {
  if (original.schema !== 1 || current.schema !== 1 || current.platform !== original.platform ||
      original.serviceFile !== current.serviceFile || original.serviceHash !== current.serviceHash ||
      original.nativeHash !== current.nativeHash || !isDeepStrictEqual(original.launch, current.launch)) {
    throw new Error("Original service registration changed. Review service settings before retrying.")
  }
}

function obsoleteDownload(candidate: UpdateState, control: UpdateControl, version: string) {
  if (!/^[a-f0-9-]{36}$/.test(candidate.id) || candidate.oldRuntime !== control.runtime ||
      candidate.newMayHaveStarted || candidate.backupReady || candidate.backupBatch || candidate.dataRestored ||
      candidate.profileAccepted || typeof candidate.targetTag !== "string") return false
  try { return !newerRelease(candidate.targetTag, version) } catch { return false }
}

/** A crashed website download may have been claimed before interruption. Keep
 * the exact previous state. Only advance identical pre-switch records, never
 * a desktop handover, a backup, or a transaction in need of rollback. */
async function retirePreparation(root: string, current: UpdateState, control: UpdateControl, version: string) {
  if (!["queued", "preparing", "waiting-for-idle"].includes(current.phase) ||
      !obsoleteDownload(current, control, version)) return false
  const transactions = path.join(root, "transactions")
  const directory = path.join(transactions, current.id)
  const journal = path.join(directory, "journal.json")
  const archive = path.join(root, "obsolete-state-" + current.id + ".json")
  const state = path.join(root, "state.json")
  const error = "Archived an obsolete download before switching. The installed version is already as new or newer."
  for (const dir of [transactions, directory]) if (await exists(dir)) await assertPlainDirectory(dir)
  if (await exists(path.join(directory, "desktop-transition.json")) || !(await lstat(state)).isFile()) return false
  const archived = await exists(archive)
  if (archived && !isDeepStrictEqual(await json(archive), current)) return false
  let finished = { ...current, phase: "failed" as const, updatedAt: new Date().toISOString(), error }
  if (await exists(journal)) {
    if (!(await lstat(journal)).isFile()) return false
    const previous = await json<UpdateState>(journal)
    if (!isDeepStrictEqual(previous, current)) {
      // Resume our own interrupted journal publication only.
      if (!archived || !isDeepStrictEqual(previous, { ...finished, updatedAt: previous.updatedAt })) return false
      finished = { ...finished, updatedAt: previous.updatedAt }
    }
  } else if (current.phase !== "queued") return false
  if (!isDeepStrictEqual(await json(state), current)) return false
  if (!archived) await atomicJson(archive, current)
  await atomicJson(journal, finished)
  await atomicJson(state, finished)
  return true
}

/** Only a verified package installation can prove an old download is obsolete.
 * Do not call claimRequest here: a newer request must never start implicitly.
 */
export async function retireObsoleteRequest(deployment: UpdateDeployment, control: UpdateControl, version: string, progress: (text: string) => void) {
  const { root } = deployment
  const request = path.join(root, "request.json")
  const state = path.join(root, "state.json")
  if (control.paused || control.validationId) return
  if (!await exists(request) && (!await exists(state) || FINISHED_PHASES.has((await json<UpdateState>(state)).phase))) return
  await withWorkerLease(deployment, async () => {
    if (await desktopTransitionPending(root)) return
    const setup = path.join(root, "setup.json")
    if (await exists(setup) && (await json<{phase: string}>(setup)).phase !== "enabled") return
    if (!isDeepStrictEqual(await json(path.join(root, "control.json")), control)) return
    if (await exists(state)) {
      const current = await json<UpdateState>(state)
      if (!FINISHED_PHASES.has(current.phase)) {
        if (!await retirePreparation(root, current, control, version)) return
        progress("An interrupted download was already obsolete. Its record was archived.")
      }
    }
    if (!await exists(request) || !(await lstat(request)).isFile()) return
    const candidate = await json<UpdateState>(request).catch(() => null)
    if (!candidate || candidate.phase !== "queued" || !obsoleteDownload(candidate, control, version)) return
    if (!isDeepStrictEqual(await json(request), candidate)) return
    await rename(request, path.join(root, "obsolete-request-" + randomUUID() + ".json"))
    progress("The queued download is already installed or older. Its record was archived.")
  }, { waitMs: 32_000, onWait: () => progress("Waiting for the existing update to finish…") })
}
