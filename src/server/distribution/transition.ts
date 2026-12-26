import { reusableController, verifyControllerFiles } from "./controller-reuse"
import { checkRollbackLevel, checkTransitionAccess, disableCompletedSetup, suspendRegisteredTask, waitForLogs } from "./windows-transition"
import { execFileSync } from "node:child_process"
import { isDeepStrictEqual } from "node:util"
import { preflight } from "./storage-preflight"
import { reversibleProfile } from "./profile-contract"
import { checkMove, stageProfile, restoreProfile, releaseOriginal } from "./profile-move"
import { retireSupersededPackages } from "../updater/retention"
import { profileHome } from "../windows-storage"
import { agentExecutable, installAgentHelper } from "../service/macos-agent"
import { randomUUID } from "node:crypto"
import { chmod, copyFile, link, mkdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { resolveServiceBackend, runServiceCommand } from "../service"
import { generateLaunchAgentPlist, waitForServiceToUnload } from "../service/macos"
import { buildWindowsServicePowerShell, buildWindowsTaskXml, encodeWindowsPowerShell, encodeWindowsTaskXml } from "../service/windows"
import { assertCommandSucceeded } from "../service/types"
import { appCommand, appStatus, leaseAlive, pauseManagedServer, resumeManagedServer, UpdateBusyError, waitUntil } from "../updater/control"
import { UpdateEngine, probeRuntime, verifyRuntime } from "../updater/engine"
import { withWorkerLease, workerActive } from "../updater/lease"
import { assertPlainDirectory, atomicJson, exists, inside, json, manifest, sameManifest, type Manifest } from "../updater/files"
import { desktopTransitionPending, FINISHED_PHASES, newerRelease, desktopTag, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "../updater/model"
import { DEFAULT_WORKER, SETUP_WORKER, retireInstaller, installUpdateWorker, macosUpdaterPlist, wakeUpdateWorker, windowsUpdaterXml, type WorkerIdentity } from "../updater/native"
import { requireVisibleWatchdog } from "../updater/processes"
import { captureServiceRegistration, verifyServiceRegistration, windowsServiceCommand, windowsServiceHash, type ServiceRegistration } from "../updater/registration"
import { BUNDLE_FILE, installerSource, stagedWindowsRuntime, bunRelativePath, copyBundle, sha256, verifyBundle, validateBundle, type RuntimeBundle } from "./bundle"
import { prepareRuntimeTransport } from "../connect/transport"
import { saveDesktopReceipt } from "./desktop"

export const TRANSITION_FILE = "desktop-transition.json"
export const TRANSITION_WORKER: WorkerIdentity = { agent: "com.bzbj.stillon.desktop-transition", task: "StillOn Desktop Transition", mode: "desktop-worker", file: "desktop-transition-task.xml" }
const DESKTOP_IDLE_SECONDS = 10 * 60
const TERMINAL = new Set(["succeeded", "rolled-back", "failed"])

interface NativeSnapshot { file: string; bytes: string; registration?: ServiceRegistration; nativeXml?: string; command?: string }
export interface DesktopTransition {
  interruptWork?: boolean
  deferred?: boolean
  schema: 1
  id: string
  phase: "queued" | "switching" | "succeeded" | "rolled-back" | "failed" | "recovery-required"
  oldRuntime: string
  newRuntime: string
  oldDeployment: UpdateDeployment
  newDeployment: UpdateDeployment
  app: NativeSnapshot
  updater?: NativeSnapshot
  metadata: Record<string, unknown | null>
  moveRoot?: string
  reuseProfile?: boolean
  isolatedActivation?: boolean
  reuseController?: boolean
  targetManifestHash?: string
  sourceManifest: Manifest
  environmentHash?: string
  connectOrigin?: string
  updatedAt: string
  error?: string
}

export interface TransitionNativeEffects {
  check: (applicationOnly?: boolean) => Promise<void>
  stopUpdater: () => Promise<void>
  install: () => Promise<void>
  restore: () => Promise<void>
  restoreUpdater: () => Promise<void>
  receipt: () => Promise<void>
}

function managedLaunch(deployment: UpdateDeployment) {
  return { ...deployment.launch, args: [deployment.controller, "serve", deployment.root], workingDirectory: deployment.root, environmentFile: undefined }
}

function updaterFile(deployment: UpdateDeployment, worker = DEFAULT_WORKER) {
  return deployment.platform === "win32" ? path.join(deployment.root, worker.file)
    : path.join(deployment.launch.homeDirectory, "Library", "LaunchAgents", worker.agent + ".plist")
}

async function assertReady(deployment: UpdateDeployment, interruptWork = false) {
  if (await exists(path.join(deployment.root, "request.json"))) throw new Error("Wait for the queued update before switching installation channels.")
  const setup = path.join(deployment.root, "setup.json")
  if (await exists(setup) && (await json<{ phase: string }>(setup)).phase !== "enabled") throw new Error("Finish managed service setup or recovery first.")
  const state = path.join(deployment.root, "state.json")
  if (await exists(state) && !FINISHED_PHASES.has((await json<UpdateState>(state)).phase)) throw new Error("Finish the current update or recovery first.")
  const runner = await json<UpdateRunnerStatus>(path.join(deployment.root, "runner.json"))
  const health = await appStatus(deployment)
  if (!health?.ok || health.updateInstance !== runner.instance || health.updateProtocol !== 1) throw new Error("The recorded StillOn service must be healthy before migration.")
  try { await appCommand(deployment, runner.secret, "check", interruptWork) }
  catch (error) {
    // Confirmed desktop upgrades may stage program files while the user works.
    // The worker checks again and waits before it can pause the old service.
    if (!interruptWork || !(error instanceof UpdateBusyError)) throw error
  }
}

// Compare typed plist values, including every executable, argument and path.
// Carry proxy values only through the existing protected service snapshot.
function plist(input: Buffer | string) {
  try {
    return JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "--", "-"],
      { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }))
  } catch { throw new Error("Cannot read the StillOn service configuration.") }
}

export function macServiceProxy(bytes: Buffer, expected: string) {
  const actual = plist(bytes)
  const proxy: Record<string, string> = {}
  for (const [key, value] of Object.entries(actual.EnvironmentVariables ?? {})) {
    if (/^(?:https?|all|no)_proxy$/i.test(key) && typeof value === "string" && !/[\x00-\x1f]/.test(value)) {
      proxy[key] = value
      delete actual.EnvironmentVariables[key]
    }
  }
  if (!isDeepStrictEqual(actual, plist(expected))) throw new Error("Review custom StillOn launch settings before upgrading.")
  return proxy
}

export async function captureKnownServices(deployment: UpdateDeployment) {
  const launch = managedLaunch(deployment)
  const app = await captureServiceRegistration(deployment.platform, launch)
  const appBytes = Buffer.from(await readFile(app.serviceFile))
  const file = updaterFile(deployment)
  const updaterBytes = deployment.controllerUpdates ? undefined : Buffer.from(await readFile(file))
  if (deployment.platform === "darwin") {
    macServiceProxy(appBytes, generateLaunchAgentPlist(launch))
    let daily = false
    if (updaterBytes) {
      const updater = plist(updaterBytes)
      daily = updater.RunAtLoad === false && updater.StartInterval === 86400
      const expected = macosUpdaterPlist({ ...deployment, macosDailyUpdater: daily ? true : undefined })
      if (!isDeepStrictEqual(updater, plist(expected))) throw new Error("Review custom StillOn updater settings before upgrading.")
    }
    return { daily, app: { file: app.serviceFile, bytes: appBytes.toString("base64"), registration: app }, updater: updaterBytes && { file, bytes: updaterBytes.toString("base64") } }
  }
  const identity = await runServiceCommand("whoami.exe", [])
  assertCommandSucceeded("Inspect Windows service identity", identity)
  const appText = appBytes.toString("utf16le").replace(/^\uFEFF/, "")
  if (appText !== buildWindowsTaskXml(launch, identity.stdout.trim())) throw new Error("The Windows service has custom settings. Review them before migrating.")
  const command = updaterBytes ? await windowsServiceCommand(file) : undefined
  const expected = windowsUpdaterXml(deployment, identity.stdout.trim()).match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)?.[1]
  if (updaterBytes && command !== expected) throw new Error("The updater launch command changed. Review it before migrating.")
  async function nativeXml(task: string, expectedCommand: string) {
    const result = await runServiceCommand("schtasks.exe", ["/Query", "/TN", task, "/XML"])
    assertCommandSucceeded("Inspect registered task", result)
    if (!result.stdout.includes("-EncodedCommand " + expectedCommand)) throw new Error("The registered task differs from the recorded service.")
    return result.stdout
  }
  return { app: { file: app.serviceFile, bytes: appBytes.toString("base64"), registration: app,
    nativeXml: await nativeXml("StillOn", encodeWindowsPowerShell(buildWindowsServicePowerShell(launch))) },
    updater: updaterBytes && command ? { file, bytes: updaterBytes.toString("base64"), command, nativeXml: await nativeXml(DEFAULT_WORKER.task, command) } : undefined }
}

// Keep the historical exception for already recorded Preview 5 -> 6 jobs.
export function compatibleProfile(old: RuntimeBundle | undefined, next: RuntimeBundle) {
  if (reversibleProfile(old, next)) return true
  if (!old || old.revision !== "5e44ca046e5432e5c23ffc508af3e0bfd013f7f1" ||
      old.version !== "0.8.8.5" || next.version !== "0.8.8.6" ||
      old.platform !== next.platform || old.architecture !== next.architecture) return false
  const unchanged = (file: string) => file === "runtime/connect.json" || file === "bun.lock" ||
    (file.startsWith("src/") && !file.startsWith("src/server/distribution/") &&
     !["src/server/updater/model.ts", "src/server/updater/engine.ts"].includes(file))
  return [...new Set([...Object.keys(old.files), ...Object.keys(next.files)])]
    .every(name => !unchanged(name) || old.files[name]?.sha256 === next.files[name]?.sha256)
}

/** Wake only the already authorized transaction. Never let a delayed check
 * schedule a different package or silently approve a new recovery attempt. */
export async function resumeInterruptedDesktopTransition(root: string, expected: DesktopTransition, report?: (message: string) => void) {
  const file = path.join(root, TRANSITION_FILE)
  const pending = await json<DesktopTransition>(file)
  if (pending.id !== expected.id || TERMINAL.has(pending.phase) || await workerActive(root)) return
  if (pending.phase === "recovery-required" &&
      (expected.phase !== "recovery-required" || pending.updatedAt !== expected.updatedAt)) return
  report?.("Checking the interrupted installation before resuming…")
  const next = pending.newDeployment
  if (pending.schema !== 1 || !/^[a-f0-9-]{36}$/.test(pending.id) ||
      pending.oldDeployment.root !== root || next.root !== root || next.platform !== process.platform ||
      next.launch.homeDirectory !== pending.oldDeployment.launch.homeDirectory ||
      next.launch.workingDirectory !== pending.newRuntime ||
      (expected.targetManifestHash && pending.targetManifestHash !== expected.targetManifestHash))
    throw Error("The previous installation cannot be identified. Its recovery files were preserved.")
  const releases = path.join(root, "releases")
  await assertPlainDirectory(releases)
  inside(releases, path.relative(releases, await realpath(pending.newRuntime)))
  const bundle = await verifyBundle(pending.newRuntime, next)
  checkTargetInventory(pending, bundle)
  await verifyControllerFiles(next, bundle)
  if (!isDeepStrictEqual(await json(file), pending) || await workerActive(root)) return
  if (pending.phase === "recovery-required") {
    await atomicJson(path.join(root, "desktop-retry.json"), { id: pending.id, updatedAt: pending.updatedAt })
  }
  if (!pending.reuseController && next.platform === "darwin" && next.launch.responsibleExecutable)
    await installAgentHelper(pending.newRuntime, next.launch.homeDirectory)
  await installUpdateWorker(next, runServiceCommand, TRANSITION_WORKER)
  if (next.platform === "win32") await wakeUpdateWorker(next, runServiceCommand, TRANSITION_WORKER)
}

/** Stage immutable bytes; no Git, install, build, data access or service replacement. */
export async function requestDesktopTransition(source: string, root: string, report?: (message: string) => void, verified?: RuntimeBundle, step?: (name: string) => void, active?: RuntimeBundle, interruptWork = false) {
  root = await realpath(root)
  const file = path.join(root, TRANSITION_FILE)
  if (await exists(file)) {
    const pending = await json<DesktopTransition>(file)
    if (!TERMINAL.has(pending.phase)) {
      await resumeInterruptedDesktopTransition(root, pending, report)
      return pending
    }
  }
  const oldDeployment = await json<UpdateDeployment>(path.join(root, "deployment.json"))
  if (oldDeployment.schema !== 1 || await realpath(oldDeployment.root) !== root || oldDeployment.dataRoot !== path.join(profileHome(oldDeployment.launch.homeDirectory), ".stillon")) throw new Error("Unsupported managed installation layout.")
  const wait = { waitMs: 32_000, onWait: () => report?.("Waiting for StillOn to finish the previous update…") }
  if (await leaseAlive(root)) await withWorkerLease(oldDeployment, async () => {}, wait)
  await assertReady(oldDeployment, interruptWork)
  const oldRuntime = (await json<UpdateControl>(path.join(root, "control.json"))).runtime
  const runner = await json<UpdateRunnerStatus>(path.join(root, "runner.json"))
  if (runner.runtime !== oldRuntime || runner.stopped) throw Error("The running service and startup selection disagree. No files were replaced.")
  const stateFile = path.join(root,"state.json")
  if (await exists(stateFile)) {
    const state = await json<UpdateState>(stateFile)
    if (!/^[a-f0-9-]{36}$/.test(state.id)) throw Error("Invalid update record. No files were replaced.")
    const journal = path.join(root,"transactions",state.id,"journal.json")
    if (await exists(journal) && (await json<UpdateState>(journal)).phase !== state.phase)
      throw Error("Recovery records disagree. Keep the current installation and backups until recovery is verified.")
  }
  // Reuse the manifest verified in this launch. copyBundle independently
  // verifies all destination bytes before anything is activated.
  const bundle = verified ? validateBundle(verified, oldDeployment) : await verifyBundle(source, oldDeployment)
  for (const name of [".stillon", ".stillon-dev", ".kanna", ".kanna-dev"]) {
    if (await exists(path.join(oldRuntime, name))) throw new Error("Runtime-local user data needs a separate migration. The original installation was kept.")
  }
  const version = (await json<{ version: string }>(path.join(oldRuntime, "package.json"))).version
  if (newerRelease(version, bundle.version)) throw new Error("This installer is older than the running StillOn. Download a newer installer.")
  report?.("Checking registered services before the upgrade...")
  const snapshots = await captureKnownServices(oldDeployment)
  if (oldDeployment.platform === "win32" && await exists(path.join(root, "setup.json")) &&
      (await json<{ phase: string }>(path.join(root, "setup.json"))).phase === "enabled") {
    const user = await runServiceCommand("whoami.exe", [])
    assertCommandSucceeded("Inspect setup owner", user)
    const command = windowsUpdaterXml(oldDeployment, user.stdout.trim(), new Date(), SETUP_WORKER).match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)?.[1]
    if (command) await disableCompletedSetup(runServiceCommand, command)
  }
  const id = randomUUID()
  const direct = stagedWindowsRuntime(source, root) && source !== oldRuntime
  const newRuntime = direct ? source : path.join(root, "releases", "desktop-" + bundle.buildId + "-" + id)
  const moveRoot = active && process.platform === "win32" ? process.env.STILLON_MOVE_PROFILE : undefined
  if (moveRoot) {
    const home = oldDeployment.launch.homeDirectory
    if (profileHome(home) !== home) throw new Error("Only the original profile can be moved.")
    checkMove(home,moveRoot)
  }
  const reuseProfile = !moveRoot && !oldDeployment.launch.environmentFile && !!active &&
    oldDeployment.launch.workingDirectory === oldRuntime && compatibleProfile(active,bundle)
  const isolatedActivation = reuseProfile && reversibleProfile(active, bundle)
  const reuseController = isolatedActivation && !snapshots.updater && await reusableController(oldDeployment, active!, bundle)
  if (oldDeployment.platform === "win32") {
    if (reuseController) checkRollbackLevel("StillOn", snapshots.app.nativeXml!)
    else await checkTransitionAccess(runServiceCommand, snapshots.app.nativeXml!, snapshots.updater?.nativeXml)
  }
  let connectOrigin: string | undefined
  const previousConnect = path.join(oldRuntime, "runtime/connect.json")
  if (!reuseProfile && await exists(previousConnect)) {
    const configured = await json<{ origin: string }>(previousConnect)
    const origin = new URL(configured.origin)
    if (origin.protocol !== "https:" || origin.origin !== configured.origin || origin.username || origin.password) throw new Error("Review the source installation's Connect service configuration before migrating.")
    connectOrigin = origin.origin
  }
  const installedBytes = direct ? 0 : Object.values(bundle.files).reduce((sum,file)=>sum+file.size,0)
  const controllerBytes = reuseController ? 0 : bundle.files[bunRelativePath(oldDeployment.platform)].size + bundle.files["runtime/controller.js"].size
  await preflight(oldDeployment, installedBytes + controllerBytes, moveRoot, reuseProfile)
  await assertReady(oldDeployment, interruptWork)
  const directory = path.join(root, "controllers", "desktop-" + id)
  let published = false
  if (await exists(directory) || (!direct && await exists(newRuntime))) throw Error("The new StillOn staging directory already exists.")
  try {
    if (direct) step?.("direct")
    else {
      step?.("copy")
      await copyBundle(source, newRuntime, bundle, report, step)
    }
    if (reuseProfile) step?.("reuse")
    step?.("prepare")
    report?.("Checking the bundled Connect component...")
    await prepareRuntimeTransport(newRuntime, { homeDirectory: oldDeployment.launch.homeDirectory,
      localAppDataDirectory: oldDeployment.launch.localAppDataDirectory, installerSource: installerSource(source), legacyRuntime: oldRuntime, report })
    let { controller } = oldDeployment
    let { executable } = oldDeployment.launch
    if (!reuseController) {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      executable = path.join(directory, oldDeployment.platform === "win32" ? "bun.exe" : "bun")
      controller = path.join(directory, "controller.js")
      await copyFile(path.join(newRuntime, bunRelativePath(oldDeployment.platform)), executable)
      await chmod(executable, 0o755)
      await copyFile(path.join(newRuntime, "runtime/controller.js"), controller)
    }
    const previousEntry = path.join(oldDeployment.launch.workingDirectory, "bin", "stillon")
    if (!oldDeployment.launch.args.includes(previousEntry)) throw new Error("Unrecognized source service CLI layout.")
    const newDeployment: UpdateDeployment = { ...oldDeployment, controllerUpdates: true, root, controller, launch: { ...oldDeployment.launch, executable,
      ...(!reuseController && oldDeployment.platform === "win32" ? { windowsWatchdogId: id } : {}),
      responsibleExecutable: oldDeployment.platform === "darwin" ? agentExecutable(oldDeployment.launch.homeDirectory) : undefined,
      workingDirectory: newRuntime, args: oldDeployment.launch.args.map(arg => arg === previousEntry ? path.join(newRuntime, "bin", "stillon") : arg) } }
    if (snapshots.daily) {
      delete newDeployment.controllerUpdates
      newDeployment.macosDailyUpdater = true
    } else delete newDeployment.macosDailyUpdater
    if (!newDeployment.launch.args.includes("--no-open")) newDeployment.launch.args.push("--no-open")
    if (moveRoot) newDeployment.dataRoot = path.join(moveRoot, ".stillon")
    await verifyControllerFiles(newDeployment, bundle)
    const metadata: Record<string, unknown | null> = {}
    for (const name of ["desktop.json", "desktop-receipt.json"]) metadata[name] = await exists(path.join(root, name)) ? await json(path.join(root, name)) : null
    report?.("Recording the current installation for recovery...")
    const transition: DesktopTransition = { schema: 1, id, interruptWork, phase: "queued", oldRuntime, newRuntime, oldDeployment, newDeployment,
      ...snapshots, metadata, connectOrigin, moveRoot, reuseProfile, isolatedActivation, reuseController,
      // The checked package inventory already covers every program file. Pin
      // it as a unit and have the worker independently verify the files once.
      targetManifestHash: sha256(JSON.stringify(bundle)),
      sourceManifest: isolatedActivation ? { [BUNDLE_FILE]: sha256(JSON.stringify(active)) } : await manifest(oldRuntime, true),
      ...(oldDeployment.launch.environmentFile ? { environmentHash: sha256(await Bun.file(oldDeployment.launch.environmentFile).bytes()) } : {}), updatedAt: new Date().toISOString() }
    // The root journal is the commit point. No per-transaction queued record
    // can outlive a rejected publication and prevent future package cleanup.
    await withWorkerLease(oldDeployment, async () => {
      await assertReady(oldDeployment, interruptWork)
      if (await desktopTransitionPending(root) ||
          (await json<UpdateControl>(path.join(root, "control.json"))).runtime !== oldRuntime ||
          !isDeepStrictEqual(await json(path.join(root, "deployment.json")), oldDeployment))
        throw new Error("The active version changed. Reopen this installer.")
      const transaction = path.join(root, "transactions", id)
      await mkdir(transaction, {recursive:true,mode:0o700})
      await atomicJson(file, transition)
      published = true
      await atomicJson(path.join(transaction, TRANSITION_FILE), transition)
    }, wait)
    if (!reuseController && newDeployment.platform === "darwin") await installAgentHelper(newRuntime, newDeployment.launch.homeDirectory)
    report?.("Starting the background update worker...")
    await installUpdateWorker(newDeployment, runServiceCommand, TRANSITION_WORKER)
    // launchd starts the job on bootstrap. A second kickstart can race a
    // fast exit and report failure after the transaction already completed.
    if (newDeployment.platform === "win32") await wakeUpdateWorker(newDeployment, runServiceCommand, TRANSITION_WORKER)
    return transition
  } catch (error) {
    // A directory fsync may fail after rename. Keep the bytes if the root
    // record is unreadable or the task has already become visible to a worker.
    const visible = await exists(file) ? await json<DesktopTransition>(file).catch(() => null) : undefined
    if (!published && (visible === undefined || (visible?.id && visible.id !== id))) {
      for (const staged of [...(reuseController ? [] : [directory]), ...(direct ? [] : [newRuntime])]) {
        await rm(staged, {recursive:true,force:true}).catch(() => report?.("Unused program files could not be removed. The previous installation is unchanged."))
      }
    }
    throw error
  }
}

async function stopNative(deployment: UpdateDeployment, updater: boolean, ...commands: (string | undefined)[]) {
  if (deployment.platform === "win32")
    return suspendRegisteredTask(runServiceCommand, updater ? "StillOn Updater" : "StillOn", commands)
  const label = updater ? DEFAULT_WORKER.agent : "com.bzbj.stillon"
  const domain = "gui/" + process.getuid!()
  const query = await runServiceCommand("/bin/launchctl", ["print", domain + "/" + label])
  if (query.code === 0) assertCommandSucceeded("Stop owned service", await runServiceCommand("/bin/launchctl", ["bootout", domain + "/" + label]))
  else if (![3, 113].includes(query.code ?? -1)) assertCommandSucceeded("Inspect owned service", query)
}

async function restoreSnapshot(deployment: UpdateDeployment, snapshot: NativeSnapshot, task: string, label: string) {
  await writeFile(snapshot.file, Buffer.from(snapshot.bytes, "base64"), { mode: 0o600 })
  if (deployment.platform === "win32") {
    const imported = snapshot.file + ".restore.xml"
    await writeFile(imported, encodeWindowsTaskXml(snapshot.nativeXml!.replace(/^\uFEFF/, "")), { mode: 0o600 })
    try { assertCommandSucceeded("Restore owned task", await runServiceCommand("schtasks.exe", ["/Create", "/TN", task, "/XML", imported, "/F"])) }
    finally { await unlink(imported) }
    if (task === "StillOn") assertCommandSucceeded("Start restored service", await runServiceCommand("schtasks.exe", ["/Run", "/TN", task]))
  } else {
    const domain = "gui/" + process.getuid!()
    const query = await runServiceCommand("/bin/launchctl", ["print", domain + "/" + label])
    if (query.code === 0) {
      assertCommandSucceeded("Stop replacement service", await runServiceCommand("/bin/launchctl", ["bootout", domain + "/" + label]))
      await waitForServiceToUnload(runServiceCommand, domain + "/" + label, {
        now: Date.now, sleep: ms => Bun.sleep(ms), pollIntervalMs: 100, timeoutMs: 5000,
      })
    } else if (query.signal !== null || ![3,113].includes(query.code ?? -1)) assertCommandSucceeded("Inspect replacement service",query)
    assertCommandSucceeded("Restore owned service", await runServiceCommand("/bin/launchctl", ["bootstrap", domain, snapshot.file]))
  }
}

export function nativeTransitionEffects(t: DesktopTransition): TransitionNativeEffects {
  const old = t.oldDeployment
  const next = t.newDeployment
  return {
    async check(applicationOnly) {
      await verifyServiceRegistration(t.app.registration!)
      if (old.platform === "win32") {
        if (t.reuseController) checkRollbackLevel("StillOn", t.app.nativeXml!)
        else await checkTransitionAccess(runServiceCommand, t.app.nativeXml!, applicationOnly ? undefined : t.updater?.nativeXml)
        await requireVisibleWatchdog(t.app.registration!.windowsCommand!)
      }
      if (applicationOnly) return
      if (!t.updater) {
        if (!old.controllerUpdates) throw new Error("Missing legacy updater snapshot")
        return
      }
      if (sha256(await Bun.file(t.updater.file).bytes()) !== sha256(Buffer.from(t.updater.bytes, "base64"))) throw new Error("Updater settings changed during migration preparation.")
      if (old.platform === "win32" && t.updater.nativeXml && sha256(t.updater.nativeXml.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim()) !== await windowsServiceHash(runServiceCommand, DEFAULT_WORKER.task)) throw new Error("Registered updater changed during preparation.")
    },
    async stopUpdater() {
      if (!t.updater) return
      await stopNative(old, true, t.updater.command)
      if (old.platform === "win32") assertCommandSucceeded("Retire legacy updater", await runServiceCommand("schtasks.exe", ["/Delete", "/TN", DEFAULT_WORKER.task, "/F"]))
      await unlink(t.updater.file)
    },
    async install() {
      if (old.platform === "win32") await stopNative(old, false, t.app.registration?.windowsCommand)
      if (old.platform === "win32") await waitForLogs(runServiceCommand, managedLaunch(old))
      const launch = managedLaunch(next)
      if (next.platform === "darwin") launch.macosProxy = macServiceProxy(Buffer.from(t.app.bytes, "base64"), generateLaunchAgentPlist(managedLaunch(old)))
      await resolveServiceBackend(next.platform).install({ launch, run: runServiceCommand, log: console.log, warn: console.warn })
      if (!next.controllerUpdates) await installUpdateWorker(next)
    },
    async restore() {
      if (old.platform === "win32") {
        await stopNative(next, false, encodeWindowsPowerShell(buildWindowsServicePowerShell(managedLaunch(next))), t.app.registration?.windowsCommand)
        await waitForLogs(runServiceCommand, managedLaunch(old))
      }
      await restoreSnapshot(old, t.app, "StillOn", "com.bzbj.stillon")
      if (t.updater) await restoreSnapshot(old, t.updater, DEFAULT_WORKER.task, DEFAULT_WORKER.agent)
    },
    async restoreUpdater() { if (t.updater) await restoreSnapshot(old, t.updater, DEFAULT_WORKER.task, DEFAULT_WORKER.agent) },
    receipt: () => saveDesktopReceipt(next),
  }
}

function checkTargetInventory(t: DesktopTransition, bundle: RuntimeBundle) {
  if (t.targetManifestHash !== undefined && sha256(JSON.stringify(bundle)) !== t.targetManifestHash)
    throw Error("The requested StillOn package changed. Reopen the original installer.")
}

/** Runs under the shared authenticated lease, with an independent recovery task. */
export async function executeDesktopTransition(t: DesktopTransition, native: TransitionNativeEffects) {
  const old = t.oldDeployment
  const next = t.newDeployment
  const home = old.launch.homeDirectory
  const move = t.moveRoot
  if (move && (old.dataRoot !== path.join(home, ".stillon") || next.dataRoot !== path.join(checkMove(home, move), ".stillon"))) {
    throw new Error("Unexpected profile move layout.")
  }
  const file = path.join(old.root, TRANSITION_FILE)
  async function save(phase: DesktopTransition["phase"], error?: string) {
    t = { ...t, phase, error, updatedAt: new Date().toISOString() }
    await atomicJson(path.join(old.root, "transactions", t.id, "desktop-transition.json"), t)
    await atomicJson(file, t)
  }
  if (TERMINAL.has(t.phase)) return
  const stateFile = path.join(old.root, "state.json")
  const request = path.join(old.root, "request.json")
  const reserved = { id: t.id, phase: "preparing", oldRuntime: t.oldRuntime, newRuntime: t.newRuntime }
  async function releaseReservation() {
    if (await exists(request) && isDeepStrictEqual(await json(request).catch(() => null), reserved)) await unlink(request)
  }
  // The engine has no journal yet. A failed timer restore must leave a
  // retryable transition, even when the original app never stopped.
  async function restoreBeforeSwitch(reason: string) {
    try {
      await native.restoreUpdater()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      await save("recovery-required", "Could not restore the update schedule. Reopen the installer to retry. " + detail)
      throw error
    }
    await save("failed", reason)
  }
  let checked: RuntimeBundle | undefined
  const waitForWork = t.interruptWork === true && !move
  let recheckFiles = t.phase !== "queued"
  if (t.phase === "queued") {
    try {
      // Interrupted between reserving the request slot and publishing the
      // switching phase. Only the exact reservation for this task can be reused.
      await releaseReservation()
      await assertReady(old, t.interruptWork)
      if ((await json<UpdateControl>(path.join(old.root, "control.json"))).runtime !== t.oldRuntime
        || JSON.stringify(await json(path.join(old.root, "deployment.json"))) !== JSON.stringify(old)) throw new Error("The installation changed after migration was prepared. Reopen the installer to prepare again.")
      await native.check()
      // Reserve the normal request slot while holding its shared worker lease.
      // Legacy workers reject this preparing-only reservation after interruption.
      const reservation = path.join(old.root, "request-" + randomUUID() + ".tmp")
      await atomicJson(reservation, reserved)
      try { await link(reservation, request) }
      finally { await unlink(reservation) }
      await save("switching")
      if (!t.reuseController) await native.stopUpdater()
      const bundle = checked = await verifyBundle(t.newRuntime, next)
      checkTargetInventory(t, bundle)
      await atomicJson(stateFile, { id: t.id, phase: "queued", targetTag: desktopTag(bundle.version), prepareOnly: false,
        ...(waitForWork ? { idleWaitSeconds: DESKTOP_IDLE_SECONDS } : {}),
        oldRuntime: t.oldRuntime, newRuntime: t.newRuntime, updatedAt: new Date().toISOString() } satisfies UpdateState)
      await releaseReservation()
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await releaseReservation()
      if ((await json<DesktopTransition>(file)).phase === "switching") return restoreBeforeSwitch(reason)
      await save("failed", reason)
      return
    }
  }
  // Interruption between disabling the timer and publishing the update request.
  if (!await exists(stateFile) || (await json<UpdateState>(stateFile)).id !== t.id) {
    await releaseReservation()
    return restoreBeforeSwitch("Migration was interrupted before switching. The original installation was kept.")
  }
  async function validateSelection(state: UpdateState) {
    if (state.id !== t.id) throw new Error("Unexpected upgrade transaction.")
    if (state.newRuntime !== t.newRuntime || state.oldRuntime !== t.oldRuntime) throw new Error("Unexpected transition runtime")
    if (!checked) checked = await verifyBundle(state.newRuntime, next)
    checkTargetInventory(t, checked)
    if (t.reuseProfile) {
      const active = await verifyBundle(t.oldRuntime, old)
      if (!compatibleProfile(active, checked) || !!t.isolatedActivation !== reversibleProfile(active, checked) ||
          move || old.launch.environmentFile || old.launch.workingDirectory !== t.oldRuntime || old.dataRoot !== next.dataRoot)
        throw new Error("Upgrade compatibility changed. Reopen the installer.")
      if (t.isolatedActivation) {
        if (t.sourceManifest[BUNDLE_FILE] !== sha256(JSON.stringify(active))) throw new Error("Installed package changed before switching.")
        if (t.reuseController) {
          if (t.updater || !isDeepStrictEqual(managedLaunch(old), managedLaunch(next)) ||
              !await reusableController(old, active, checked)) throw new Error("The shared controller no longer matches this update.")
        } else await verifyControllerFiles(next, checked)
      }
    } else if (t.isolatedActivation) throw new Error("Missing upgrade compatibility record.")
    if (t.reuseController && !t.isolatedActivation) throw new Error("Missing controller compatibility record.")
    if (!t.isolatedActivation && !sameManifest(t.sourceManifest, await manifest(t.oldRuntime, true))) throw new Error("Source files changed while migration was being prepared.")
    if (old.launch.environmentFile && sha256(await Bun.file(old.launch.environmentFile).bytes()) !== t.environmentHash) throw new Error("Service environment changed during migration preparation.")
  }
  const engine = new UpdateEngine(old, {
    async prepare(state) {
      await validateSelection(state)
      await probeRuntime(next, state.newRuntime, path.join(old.root, "transactions", t.id))
      if (!waitForWork) await appCommand(old, (await json<UpdateRunnerStatus>(path.join(old.root, "runner.json"))).secret, "check", t.interruptWork)
    },
    idle: waitForWork ? async () => {
      const runner = await json<UpdateRunnerStatus>(path.join(old.root, "runner.json"))
      const health = await appStatus(old)
      if (!health?.ok || health.updateInstance !== runner.instance || health.updateProtocol !== 1 ||
          runner.stopped || runner.runtime !== t.oldRuntime) throw new Error("The previous service changed while waiting. Reopen the installer.")
      try { await appCommand(old, runner.secret, "check", true) }
      catch (error) { recheckFiles = true; throw error }
      return true
    } : undefined,
    async beforePause() {
      const control = await json<UpdateControl>(path.join(old.root, "control.json"))
      if (control.paused || control.runtime !== t.oldRuntime || !isDeepStrictEqual(await json(path.join(old.root, "deployment.json")), old))
        throw new Error("The active installation changed during preparation. Reopen the installer.")
      if (recheckFiles) {
        checked = undefined
        await validateSelection(await json(stateFile))
        await native.check(true)
        if (!t.reuseProfile) await preflight(old, 0, move)
      }
      // A refusal between the idle check and pause also requires revalidation.
      recheckFiles = true
    },
    async pause(options) {
      try { await pauseManagedServer(old, options?.restoreOnFailure ? { ...options, interruptWork: t.interruptWork } : undefined) } catch (error) {
        // A failed native start can leave an error on an already stopped runner.
        if (await appStatus(old) || !(await json<UpdateRunnerStatus>(path.join(old.root, "runner.json"))).stopped) throw error
      }
    },
    async resume(runtime) {
      if (runtime === t.oldRuntime) {
        if (move) await restoreProfile(home, move)
        await atomicJson(path.join(old.root, "deployment.json"), old)
        if (!t.reuseController) await native.restore()
        for (const [name, data] of Object.entries(t.metadata)) {
          if (data === null) await unlink(path.join(old.root, name)).catch(error => { if (error.code !== "ENOENT") throw error })
          else await atomicJson(path.join(old.root, name), data)
        }
      } else {
        // Preserve an unbound source installation's public service setting outside
        // immutable package files. Existing linked devices keep their own origin.
        if (move) await stageProfile(home, checkMove(home, move))
        const service = path.join(next.dataRoot, "data/connect/service.json")
        if (t.connectOrigin && !await exists(service)) await atomicJson(service, { origin: t.connectOrigin })
        await atomicJson(path.join(old.root, "deployment.json"), next)
        if (!t.reuseController) await native.install()
      }
      await resumeManagedServer(old, runtime, t.isolatedActivation && runtime === t.newRuntime ? t.id : undefined)
    },
    async verify(runtime) {
      if (runtime === t.oldRuntime) return verifyRuntime(old, runtime)
      await verifyRuntime(next, runtime, 60_000, t.isolatedActivation ? t.id : undefined)
      await native.receipt()
      if (t.isolatedActivation) await pauseManagedServer(next, { interruptWork: true })
      await atomicJson(path.join(old.root, "desktop.json"), { schema: 1, runtime, phase: "installed" })
    },
    openVerifiedProfile: t.isolatedActivation ? async () => {
      await resumeManagedServer(next, t.newRuntime)
      await verifyRuntime(next, t.newRuntime)
    } : undefined,
  // For a move the original stays untouched until successful verification.
  }, { reuseProfile: !!move || t.reuseProfile === true, strictIdle: true,
    idleSessionMs: DESKTOP_IDLE_SECONDS * 1000, idlePollMs: 1000,
    deferRequested: waitForWork ? () => exists(path.join(old.root, "transactions", t.id, "install-later")) : undefined })
  try {
    await engine.execute()
    const state = await json<UpdateState>(stateFile)
    if (state.phase === "waiting-for-idle") return
    if (state.phase === "failed") await native.restoreUpdater()
    if (state.deferred) t = { ...t, deferred: true }
    await save(state.phase === "succeeded" ? "succeeded" : state.phase === "rolled-back" ? "rolled-back" : "failed", state.error)
    if (state.phase === "succeeded" && move) {
      try { await releaseOriginal(home, checkMove(home, move)) }
      catch { console.warn("StillOn moved successfully but could not reclaim all original storage.") }
    }
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error)
    const state = await json<UpdateState>(stateFile).catch(() => null)
    const original = state?.id === t.id ? state.error : undefined
    await save("recovery-required", original && original !== failure ? original + " Recovery also failed. " + failure : failure)
    throw error
  }
}

export async function runDesktopTransitionWorker(root: string) {
  const t = await json<DesktopTransition>(path.join(root, TRANSITION_FILE))
  if (t.oldDeployment.root !== root || t.newDeployment.root !== root) throw Error("Unexpected desktop installation directory.")
  if (!TERMINAL.has(t.phase)) await withWorkerLease(t.oldDeployment, async () => {
    // A periodic invocation may have read the previous attempt before the lease.
    const current = await json<DesktopTransition>(path.join(root, TRANSITION_FILE))
    if (current.id !== t.id || TERMINAL.has(current.phase)) return
    if (current.phase === "recovery-required") {
      const retryFile = path.join(root,"desktop-retry.json")
      const retry = await json<{id:string;updatedAt:string}>(retryFile).catch(() => null)
      if (retry?.id !== current.id || retry.updatedAt !== current.updatedAt) return
      await unlink(retryFile)
    }
    await executeDesktopTransition(current,nativeTransitionEffects(current))
  }, { waitMs: 32_000 })
  const result = await json<DesktopTransition>(path.join(root, TRANSITION_FILE))
  if (result.id !== t.id || !TERMINAL.has(result.phase) || await leaseAlive(root)) return
  if (result.phase === "succeeded") {
    // Give the foreground launcher the committed result immediately. Cleanup
    // reclaims its own lease only after the launcher has left, and yields to
    // the next installer. A cleanup failure cannot turn success into rollback.
    try {
      await waitUntil(async () => !await exists(root + ".desktop-lock"), 2_000, 100)
      await withWorkerLease(result.newDeployment, async () => {
        const state = await json<UpdateState>(path.join(root, "state.json"))
        if (state.id === result.id) await retireSupersededPackages(root, state)
      })
    } catch { console.warn("Postponed program cleanup until the next successful upgrade.") }
  }
  const latest = await json<DesktopTransition>(path.join(root, TRANSITION_FILE))
  if (latest.id === result.id && TERMINAL.has(latest.phase) && !await leaseAlive(root))
    await retireInstaller(t.newDeployment, TRANSITION_WORKER)
}
