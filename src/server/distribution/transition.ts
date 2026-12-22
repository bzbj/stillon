import { checkTransitionAccess, disableCompletedSetup, waitForLogs } from "./windows-transition"
import { execFileSync } from "node:child_process"
import { isDeepStrictEqual } from "node:util"
import { preflight } from "./storage-preflight"
import { checkMove, stageProfile, restoreProfile, releaseOriginal } from "./profile-move"
import { retireSupersededPackages } from "../updater/retention"
import { profileHome } from "../windows-storage"
import { agentExecutable, installAgentHelper } from "../service/macos-agent"
import { randomUUID } from "node:crypto"
import { chmod, copyFile, mkdir, open, readFile, realpath, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { resolveServiceBackend, runServiceCommand } from "../service"
import { generateLaunchAgentPlist } from "../service/macos"
import { buildWindowsServicePowerShell, buildWindowsTaskXml, encodeWindowsPowerShell, encodeWindowsTaskXml } from "../service/windows"
import { assertCommandSucceeded } from "../service/types"
import { appCommand, appStatus, leaseAlive, pauseManagedServer, resumeManagedServer } from "../updater/control"
import { UpdateEngine, probeRuntime, verifyRuntime } from "../updater/engine"
import { withWorkerLease } from "../updater/lease"
import { atomicJson, exists, json, manifest, sameManifest, type Manifest } from "../updater/files"
import { FINISHED_PHASES, newerRelease, releaseTag, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "../updater/model"
import { DEFAULT_WORKER, SETUP_WORKER, retireInstaller, installUpdateWorker, macosUpdaterPlist, wakeUpdateWorker, windowsUpdaterXml, type WorkerIdentity } from "../updater/native"
import { requireVisibleWatchdog, stopWindowsEncodedProcesses } from "../updater/processes"
import { captureServiceRegistration, verifyServiceRegistration, windowsServiceCommand, windowsServiceHash, type ServiceRegistration } from "../updater/registration"
import { BUNDLE_FILE, installerSource, stagedWindowsRuntime, bunRelativePath, copyBundle, sha256, verifyBundle, validateBundle, type RuntimeBundle } from "./bundle"
import { prepareRuntimeTransport } from "../connect/transport"
import { saveDesktopReceipt } from "./desktop"

export const TRANSITION_FILE = "desktop-transition.json"
export const TRANSITION_WORKER: WorkerIdentity = { agent: "com.bzbj.stillon.desktop-transition", task: "StillOn Desktop Transition", mode: "desktop-worker", file: "desktop-transition-task.xml" }
const TERMINAL = new Set(["succeeded", "rolled-back", "failed"])

interface NativeSnapshot { file: string; bytes: string; registration?: ServiceRegistration; nativeXml?: string; command?: string }
export interface DesktopTransition {
  interruptWork?: boolean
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
  sourceManifest: Manifest
  environmentHash?: string
  connectOrigin?: string
  updatedAt: string
  error?: string
}

export interface TransitionNativeEffects {
  check: () => Promise<void>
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
  await appCommand(deployment, runner.secret, "check", interruptWork)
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

async function captureKnownServices(deployment: UpdateDeployment) {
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

// Explicit compatibility list. Unknown builds, source migrations and changes
// to application data writers retain the full, verified snapshot path.
export function compatibleProfile(old: RuntimeBundle | undefined, next: RuntimeBundle) {
  if (!old || old.revision !== "5e44ca046e5432e5c23ffc508af3e0bfd013f7f1" ||
      old.version !== "0.8.8.5" || next.version !== "0.8.8.6" ||
      old.platform !== next.platform || old.architecture !== next.architecture) return false
  const unchanged = (file: string) => file === "runtime/connect.json" || file === "bun.lock" ||
    (file.startsWith("src/") && !file.startsWith("src/server/distribution/") &&
     !["src/server/updater/model.ts", "src/server/updater/engine.ts"].includes(file))
  return [...new Set([...Object.keys(old.files), ...Object.keys(next.files)])]
    .every(name => !unchanged(name) || old.files[name]?.sha256 === next.files[name]?.sha256)
}

/** Stage immutable bytes; no Git, install, build, data access or service replacement. */
export async function requestDesktopTransition(source: string, root: string, report?: (message: string) => void, verified?: RuntimeBundle, step?: (name: string) => void, active?: RuntimeBundle, interruptWork = false) {
  root = await realpath(root)
  const file = path.join(root, TRANSITION_FILE)
  if (await exists(file)) {
    const pending = await json<DesktopTransition>(file)
    if (!TERMINAL.has(pending.phase)) {
      if (!await leaseAlive(root)) {
        if (pending.newDeployment.platform === "darwin" && pending.newDeployment.launch.responsibleExecutable) await installAgentHelper(pending.newRuntime, pending.newDeployment.launch.homeDirectory)
        await installUpdateWorker(pending.newDeployment, runServiceCommand, TRANSITION_WORKER)
        await wakeUpdateWorker(pending.newDeployment, runServiceCommand, TRANSITION_WORKER)
      }
      return pending
    }
  }
  const oldDeployment = await json<UpdateDeployment>(path.join(root, "deployment.json"))
  if (oldDeployment.schema !== 1 || await realpath(oldDeployment.root) !== root || oldDeployment.dataRoot !== path.join(profileHome(oldDeployment.launch.homeDirectory), ".stillon")) throw new Error("Unsupported managed installation layout.")
  if (await leaseAlive(root)) throw new Error("Wait for the current update to finish before migrating.")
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
  if (oldDeployment.platform === "win32") await checkTransitionAccess(runServiceCommand, snapshots.app.nativeXml!, snapshots.updater?.nativeXml)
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
  const reuseProfile = compatibleProfile(active, bundle)
  let connectOrigin: string | undefined
  const previousConnect = path.join(oldRuntime, "runtime/connect.json")
  if (!reuseProfile && await exists(previousConnect)) {
    const configured = await json<{ origin: string }>(previousConnect)
    const origin = new URL(configured.origin)
    if (origin.protocol !== "https:" || origin.origin !== configured.origin || origin.username || origin.password) throw new Error("Review the source installation's Connect service configuration before migrating.")
    connectOrigin = origin.origin
  }
  const installedBytes = direct ? 0 : Object.values(bundle.files).reduce((sum,file)=>sum+file.size,0)
  await preflight(oldDeployment, installedBytes + bundle.files[bunRelativePath(oldDeployment.platform)].size + bundle.files["runtime/controller.js"].size,
    moveRoot)
  await assertReady(oldDeployment, interruptWork)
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
  const directory = path.join(root, "controllers", "desktop-" + id)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const executable = path.join(directory, oldDeployment.platform === "win32" ? "bun.exe" : "bun")
  await copyFile(path.join(newRuntime, bunRelativePath(oldDeployment.platform)), executable)
  await chmod(executable, 0o755)
  const controller = path.join(directory, "controller.js")
  await copyFile(path.join(newRuntime, "runtime/controller.js"), controller)
  if (sha256(await Bun.file(controller).bytes()) !== bundle.files["runtime/controller.js"].sha256 ||
      sha256(await Bun.file(executable).bytes()) !== bundle.files[bunRelativePath(oldDeployment.platform)].sha256)
    throw new Error("Controller copy failed verification.")
  const previousEntry = path.join(oldDeployment.launch.workingDirectory, "bin", "stillon")
  if (!oldDeployment.launch.args.includes(previousEntry)) throw new Error("Unrecognized source service CLI layout.")
  const newDeployment: UpdateDeployment = { ...oldDeployment, controllerUpdates: true, root, controller, launch: { ...oldDeployment.launch, executable,
    responsibleExecutable: oldDeployment.platform === "darwin" ? agentExecutable(oldDeployment.launch.homeDirectory) : undefined,
    workingDirectory: newRuntime, args: oldDeployment.launch.args.map(arg => arg === previousEntry ? path.join(newRuntime, "bin", "stillon") : arg) } }
  if (snapshots.daily) {
    delete newDeployment.controllerUpdates
    newDeployment.macosDailyUpdater = true
  } else delete newDeployment.macosDailyUpdater
  if (!newDeployment.launch.args.includes("--no-open")) newDeployment.launch.args.push("--no-open")
  if (moveRoot) newDeployment.dataRoot = path.join(moveRoot, ".stillon")
  const metadata: Record<string, unknown | null> = {}
  for (const name of ["desktop.json", "desktop-receipt.json"]) metadata[name] = await exists(path.join(root, name)) ? await json(path.join(root, name)) : null
  report?.("Recording the current installation for recovery...")
  const transition: DesktopTransition = { schema: 1, id, interruptWork, phase: "queued", oldRuntime, newRuntime, oldDeployment, newDeployment,
    ...snapshots, metadata, connectOrigin, moveRoot, reuseProfile, sourceManifest: await manifest(oldRuntime, true),
    ...(oldDeployment.launch.environmentFile ? { environmentHash: sha256(await Bun.file(oldDeployment.launch.environmentFile).bytes()) } : {}), updatedAt: new Date().toISOString() }
  // Publish a journal before registering recovery: closing the desktop launcher
  // can never abandon a partially replaced service. The old installation still runs.
  await atomicJson(path.join(root, "transactions", id, "desktop-transition.json"), transition)
  let published = false
  await withWorkerLease(oldDeployment, async () => {
    await assertReady(oldDeployment, interruptWork)
    if ((await json<UpdateControl>(path.join(root, "control.json"))).runtime !== oldRuntime)
      throw new Error("The active version changed. Reopen this installer.")
    await atomicJson(file, transition)
    published = true
  })
  if (!published) throw new Error("An update is in progress. Retry when it finishes.")
  if (newDeployment.platform === "darwin") await installAgentHelper(newRuntime, newDeployment.launch.homeDirectory)
  report?.("Starting the background update worker...")
  await installUpdateWorker(newDeployment, runServiceCommand, TRANSITION_WORKER)
  await wakeUpdateWorker(newDeployment, runServiceCommand, TRANSITION_WORKER)
  return transition
}

async function stopNative(deployment: UpdateDeployment, updater: boolean, command?: string) {
  if (deployment.platform === "win32") {
    const task = updater ? DEFAULT_WORKER.task : "StillOn"
    const result = await runServiceCommand("schtasks.exe", ["/End", "/TN", task])
    assertCommandSucceeded("Stop owned service", result)
    if (updater) assertCommandSucceeded("Suspend updater timer", await runServiceCommand("schtasks.exe", ["/Change", "/TN", task, "/Disable"]))
    if (command) await stopWindowsEncodedProcesses(command)
    return
  }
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
    if (query.code === 0) assertCommandSucceeded("Stop replacement service", await runServiceCommand("/bin/launchctl", ["bootout", domain + "/" + label]))
    assertCommandSucceeded("Restore owned service", await runServiceCommand("/bin/launchctl", ["bootstrap", domain, snapshot.file]))
  }
}

export function nativeTransitionEffects(t: DesktopTransition): TransitionNativeEffects {
  const old = t.oldDeployment
  const next = t.newDeployment
  return {
    async check() {
      await verifyServiceRegistration(t.app.registration!)
      if (old.platform === "win32") {
        await checkTransitionAccess(runServiceCommand, t.app.nativeXml!, t.updater?.nativeXml)
        await requireVisibleWatchdog(t.app.registration!.windowsCommand!)
      }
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
      if (old.platform === "win32") await stopNative(next, false, encodeWindowsPowerShell(buildWindowsServicePowerShell(managedLaunch(next))))
      await restoreSnapshot(old, t.app, "StillOn", "com.bzbj.stillon")
      if (t.updater) await restoreSnapshot(old, t.updater, DEFAULT_WORKER.task, DEFAULT_WORKER.agent)
    },
    async restoreUpdater() { if (t.updater) await restoreSnapshot(old, t.updater, DEFAULT_WORKER.task, DEFAULT_WORKER.agent) },
    receipt: () => saveDesktopReceipt(next),
  }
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
  async function releaseReservation() {
    if (await exists(request) && (await json<UpdateState>(request)).id === t.id) await unlink(request)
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
  if (t.phase === "queued") {
    try {
      await assertReady(old, t.interruptWork)
      if ((await json<UpdateControl>(path.join(old.root, "control.json"))).runtime !== t.oldRuntime
        || JSON.stringify(await json(path.join(old.root, "deployment.json"))) !== JSON.stringify(old)) throw new Error("The installation changed after migration was prepared. Reopen the installer to prepare again.")
      await native.check()
      // Reserve the normal request slot while holding its shared worker lease.
      // Legacy workers reject this preparing-only reservation after interruption.
      const reservation = await open(request, "wx", 0o600)
      try { await reservation.writeFile(JSON.stringify({ id: t.id, phase: "preparing", oldRuntime: t.oldRuntime, newRuntime: t.newRuntime })) }
      finally { await reservation.close() }
      await save("switching")
      await native.stopUpdater()
      const bundle = checked = await verifyBundle(t.newRuntime, next)
      await atomicJson(stateFile, { id: t.id, phase: "queued", targetTag: releaseTag(bundle.version), prepareOnly: false,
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
  const engine = new UpdateEngine(old, {
    async prepare(state) {
      if (state.newRuntime !== t.newRuntime || state.oldRuntime !== t.oldRuntime) throw new Error("Unexpected transition runtime")
      if (!checked) checked = await verifyBundle(state.newRuntime, next)
      if (t.reuseProfile && !compatibleProfile(validateBundle(await json(path.join(t.oldRuntime, BUNDLE_FILE)), old), checked))
        throw new Error("Upgrade compatibility changed. Reopen the installer.")
      if (!sameManifest(t.sourceManifest, await manifest(t.oldRuntime, true))) throw new Error("Source files changed while migration was being prepared.")
      if (old.launch.environmentFile && sha256(await Bun.file(old.launch.environmentFile).bytes()) !== t.environmentHash) throw new Error("Service environment changed during migration preparation.")
      await probeRuntime(next, state.newRuntime, path.join(old.root, "transactions", t.id))
      await appCommand(old, (await json<UpdateRunnerStatus>(path.join(old.root, "runner.json"))).secret, "check", t.interruptWork)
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
        await native.restore()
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
        await native.install()
      }
      await resumeManagedServer(old, runtime)
    },
    async verify(runtime) {
      await verifyRuntime(runtime === t.oldRuntime ? old : next, runtime)
      if (runtime === t.newRuntime) {
        await native.receipt()
        await atomicJson(path.join(old.root, "desktop.json"), { schema: 1, runtime, phase: "installed" })
      }
    },
  // For a move the original stays untouched until successful verification.
  }, { reuseProfile: !!move || t.reuseProfile === true })
  try {
    await engine.execute()
    const state = await json<UpdateState>(stateFile)
    if (state.phase === "failed") await native.restoreUpdater()
    await save(state.phase === "succeeded" ? "succeeded" : state.phase === "rolled-back" ? "rolled-back" : "failed", state.error)
    if (state.phase === "succeeded" && move) {
      try { await releaseOriginal(home, checkMove(home, move)) }
      catch { console.warn("StillOn moved successfully but could not reclaim all original storage.") }
    }
    if (state.phase === "succeeded") await retireSupersededPackages(old.root, state)
  } catch (error) {
    await save("recovery-required", error instanceof Error ? error.message : String(error))
    throw error
  }
}

export async function runDesktopTransitionWorker(root: string) {
  const t = await json<DesktopTransition>(path.join(root, TRANSITION_FILE))
  if (!TERMINAL.has(t.phase)) await withWorkerLease(t.oldDeployment, () => executeDesktopTransition(t, nativeTransitionEffects(t)))
  const result = await json<DesktopTransition>(path.join(root, TRANSITION_FILE))
  if (!TERMINAL.has(result.phase)) return
  // The main lease has been released. It is now safe to retire this helper.
  await retireInstaller(t.newDeployment, TRANSITION_WORKER)
}
