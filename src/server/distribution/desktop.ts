import { withWorkerLease } from "../updater/lease"
import { enqueueUpdate, claimRequest, UpdateEngine, realUpdateEffects, probeRuntime } from "../updater/engine"
import { onlinePreflight, checkUnpackSpace } from "./storage-preflight"
import { profileHome } from "../windows-storage"
import { checkTaskRetry, originalProfile, checkSourceRegistration, ensureDesktopReady, installKind, preserveUnregisteredProfile, requireFreePort } from "./desktop-state"
import { installAgentHelper, agentDirectory } from "../service/macos-agent"
import { cliFallbackPath, mergeSearchPaths } from "../cli-environment"
import { randomUUID } from "node:crypto"
import { readdir, mkdir, realpath, rename, rm, rmdir, stat, unlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createServiceLaunchSpec, manageService, resolveServiceBackend, runServiceCommand } from "../service"
import { getMacosServicePaths } from "../service/macos"
import { getWindowsServicePaths, WINDOWS_TASK_NAME } from "../service/windows"
import { assertCommandSucceeded } from "../service/types"
import { appCommand, appStatus, leaseAlive, localFetch, pauseManagedServer, waitUntil } from "../updater/control"
import { setupManagedUpdates } from "../updater/cli"
import { assertPlainDirectory, manifest, atomicJson, exists, inside, json } from "../updater/files"
import { desktopTransitionPending, FINISHED_PHASES, newerRelease, updateRoot, updateTarget, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "../updater/model"
import { UPDATE_AGENT, UPDATE_TASK } from "../updater/native"
import { stopWindowsEncodedProcesses } from "../updater/processes"
import { captureServiceRegistration, hashServiceFile, verifyServiceRegistration, windowsServiceCommand, windowsServiceHash, type ServiceRegistration } from "../updater/registration"
import type { SetupState } from "../updater/setup"
import { requestDesktopTransition } from "./transition"
import { BUNDLE_FILE, installerSource, stagedWindowsRuntime, bunRelativePath, copyBundle, validateBundle, verifyBundle, type RuntimeBundle } from "./bundle"
import { DESKTOP_WAIT_MS, desktopStep, desktopProgress, openDesktopBrowser as openBrowser, waitForDesktopTransition } from "./desktop-progress"
import { prepareRuntimeTransport } from "../connect/transport"

export interface DesktopInstallation { schema: 1; runtime: string; phase: "staged" | "installed" }

interface DesktopReceipt { service: ServiceRegistration; updaterFile?: string; updaterHash?: string; updaterNativeHash?: string }

export async function saveDesktopReceipt(deployment: UpdateDeployment) {
  const launch = { ...deployment.launch, args: [deployment.controller, "serve", deployment.root], workingDirectory: deployment.root, environmentFile: undefined }
  if (deployment.controllerUpdates) {
    await atomicJson(path.join(deployment.root, "desktop-receipt.json"), { service: await captureServiceRegistration(deployment.platform, launch) })
    return
  }
  const updaterFile = deployment.platform === "win32" ? path.join(deployment.root, "updater-task.xml")
    : path.join(deployment.launch.homeDirectory, "Library", "LaunchAgents", `${UPDATE_AGENT}.plist`)
  const receipt: DesktopReceipt = { service: await captureServiceRegistration(deployment.platform, launch), updaterFile,
    updaterHash: await hashServiceFile(updaterFile), ...(deployment.platform === "win32" ? { updaterNativeHash: await windowsServiceHash(runServiceCommand, UPDATE_TASK) } : {}) }
  await atomicJson(path.join(deployment.root, "desktop-receipt.json"), receipt)
}

export async function verifyDesktopReceipt(root: string) {
  const receipt = await json<DesktopReceipt>(path.join(root, "desktop-receipt.json"))
  await verifyServiceRegistration(receipt.service)
  if (receipt.updaterFile === undefined) {
    if (!(await json<UpdateDeployment>(path.join(root, "deployment.json"))).controllerUpdates) throw new Error("Missing updater ownership record")
    return receipt
  }
  if (await hashServiceFile(receipt.updaterFile) !== receipt.updaterHash
    || (receipt.service.platform === "win32" && await windowsServiceHash(runServiceCommand, UPDATE_TASK) !== receipt.updaterNativeHash)) {
    throw new Error("The updater service definition changed. Review the custom service before uninstalling.")
  }
  return receipt
}

export function desktopPath(home: string, platform = process.platform, inherited = process.env.PATH ?? "") {
  return mergeSearchPaths(platform, inherited, cliFallbackPath(home, platform))
}

async function verifyOwnedDeployment(root: string) {
  root = await realpath(root)
  const deployment = await json<UpdateDeployment>(path.join(root, "deployment.json"))
  if (deployment.root !== root) throw new Error("Managed installation directory changed")
  const control = await json<UpdateControl>(path.join(root, "control.json"))
  const releases = path.join(root, "releases")
  inside(releases, path.relative(releases, control.runtime))
  validateBundle(await json(path.join(control.runtime, BUNDLE_FILE)), deployment)
  return { deployment, control }
}

async function waitForDesktopSetup(root: string) {
  await waitUntil(async () => {
    const setup = await json<SetupState>(path.join(root, "setup.json"))
    if (["failed", "restored", "recovery-required"].includes(setup.phase)) throw new Error(setup.error ?? "Desktop setup needs recovery")
    return setup.phase === "enabled" && !await leaseAlive(root)
  }, DESKTOP_WAIT_MS).catch(error => { throw new Error("Managed update setup failed. " + error.message) })
  return json<SetupState>(path.join(root, "setup.json"))
}

/** First launch is explicitly confirmed by the native launcher/installer. */
export async function launchDesktop(source: string, options: { open?: boolean; port?: number; migrate?: boolean; update?: boolean } = {}) {
  desktopProgress("Checking the current installation and permissions…")
  const target = updateTarget()
  const home = os.homedir()
  let root = updateRoot()
  if (await exists(path.join(root, "deployment.json"))) root = await realpath(root)
  const marker = path.join(root, "desktop.json")
  async function transition(verified?: RuntimeBundle, active?: RuntimeBundle) {
    desktopProgress("Preparing the StillOn update… This may take several minutes.")
    desktopStep(verified ? "plan upgrade" : "plan resume")
    await requestDesktopTransition(source, root, desktopProgress, verified, desktopStep, active)
    await waitForDesktopTransition(root, { step: desktopStep })
    if (options.open !== false) await openBrowser((await json<UpdateDeployment>(path.join(root, "deployment.json"))).port)
  }
  if (await desktopTransitionPending(root)) return transition()
  const kind = await installKind(root)
  if ((options.migrate || options.update) && (kind === "managed-source" || kind === "desktop") &&
      !process.env.STILLON_MOVE_PROFILE) {
    const port = await upgradeInPlace(source, root, home)
    if (options.open !== false) await openBrowser(port)
    return
  }
  if (kind === "fresh") desktopStep("plan install")
  if (kind === "staged") desktopStep("plan staged")
  if (kind === "incomplete") throw new Error("Incomplete StillOn installation. Restore the missing installation records before retrying. No files were replaced.")
  if (kind === "registered-source") {
    if (!options.migrate) throw new Error("A registered source installation was found. Reopen the installer and confirm migration.")
    const registration = await json<ServiceRegistration>(path.join(root, "service-registration.json"))
    await verifyServiceRegistration(registration)
    const old = registration.launch.workingDirectory
    if (await originalProfile(profileHome(home)) !== ".stillon") throw new Error("Source data folder missing. Check the original profile before migrating.")
    const pkg = await json<{name:string;version:string}>(path.join(old, "package.json"))
    if (pkg.name !== "@bzbj/stillon" || await exists(path.join(old,BUNDLE_FILE))) throw new Error("Unrecognized source tree. The original installation was preserved.")
    const incoming = await verifyBundle(source, target)
    checkSourceRegistration(registration, home, pkg.version, incoming.version)
    desktopProgress("Checking the registered source service and rehearsing its build before migration…")
    await setupManagedUpdates(root)
    await waitUntil(async () => {
      const setup = await json<SetupState>(path.join(root, "setup.json"))
      if (["failed", "restored", "recovery-required"].includes(setup.phase)) throw new Error(setup.error ?? "Source setup requires recovery.")
      return setup.phase === "enabled" && !await leaseAlive(root)
    }, DESKTOP_WAIT_MS)
    return transition(incoming)
  }
  if (kind === "desktop") {
    const { deployment, control } = await verifyOwnedDeployment(root)
    desktopProgress("Verifying installed files and the incoming package…")
    const incoming = await verifyBundle(source, target)
    const active = source === control.runtime ? incoming : await verifyBundle(control.runtime, deployment)
    let setup = await exists(path.join(root, "setup.json")) ? await json<SetupState>(path.join(root, "setup.json")) : null
    if (setup?.phase === "recovery-required") {
      throw new Error("Previous setup requires recovery. Inspect the service registration before upgrading. " + (setup.error ?? ""))
    }
    if (newerRelease(active.version, incoming.version) && options.update) throw new Error("This installer is older than the running StillOn. Download a newer installer.")
    const upgrade = newerRelease(incoming.version, active.version)
    if (upgrade && !options.update) throw new Error("Open this installer and confirm the upgrade to install the newer version.")
    if (deployment.platform !== target.platform || deployment.launch.homeDirectory !== home ||
        deployment.dataRoot !== path.join(profileHome(home), ".stillon")) throw new Error("This service belongs to a different installation.")
    if (target.platform === "win32" && setup?.phase === "failed" && setup.taskAccessBlocked) {
      // Resume the original handover without reinstalling the registered task.
      desktopProgress("Checking the original StillOn background service…")
      const original = setup.registration
      checkTaskRetry(original, await json<ServiceRegistration>(path.join(root, "service-registration.json")))
      if (await realpath(original.launch.workingDirectory) !== control.runtime)
        throw new Error("Original service runtime changed. Review service settings before retrying.")
      await verifyServiceRegistration(original)
      await setupManagedUpdates(root)
      setup = await waitForDesktopSetup(root)
      await saveDesktopReceipt(await json<UpdateDeployment>(path.join(root, "deployment.json")))
      await atomicJson(marker, { schema: 1, runtime: control.runtime, phase: "installed" } satisfies DesktopInstallation)
    }
    if (!setup || setup.phase === "enabled") {
      const runner = await ensureDesktopReady(deployment, control, {
        receipt: async () => (await verifyDesktopReceipt(root)).service, progress: desktopProgress,
      })
      if (upgrade || (options.update && process.platform === "win32" && process.env.STILLON_MOVE_PROFILE)) return transition(incoming, active)
      if (!await exists(path.join(root, "desktop-receipt.json")) && (await json<DesktopInstallation>(marker)).phase === "staged") await saveDesktopReceipt(deployment)
      await atomicJson(marker, { schema: 1, runtime: runner.runtime, phase: "installed" } satisfies DesktopInstallation)
      if (options.open !== false) await openBrowser(deployment.port)
      return
    }
    throw new Error(setup.error ?? "StillOn setup or recovery is pending. Complete recovery before starting another installation.")
  }
  desktopProgress("Verifying installer files…")
  const sourceBundle = await verifyBundle(source, target)
  if (await exists(path.join(root, "deployment.json"))) {
    if (!options.migrate) throw new Error("A source installation was found. Reopen StillOn and choose Migrate to installer version. Chats and settings are kept; source edits remain in the previous runtime.")
    return transition(sourceBundle)
  }
  let reuseRunningService = false
  let install: DesktopInstallation
  if (await exists(marker)) {
    install = await json<DesktopInstallation>(marker)
    inside(path.join(root, "releases"), path.relative(path.join(root, "releases"), install.runtime))
    await verifyBundle(install.runtime, target)
    const registrationFile = path.join(root, "service-registration.json")
    if (await exists(registrationFile)) {
      const registration = await json<ServiceRegistration>(registrationFile)
      if (registration.launch.workingDirectory !== install.runtime) throw new Error("An existing custom service must be migrated explicitly")
      await verifyServiceRegistration(registration)
      const portIndex = registration.launch.args.indexOf("--port")
      const expectedPort = options.port ?? 3210
      if (portIndex < 0 || Number(registration.launch.args[portIndex+1]) !== expectedPort) throw new Error("The registered port has changed. Review service settings before retrying.")
      const response = await localFetch(`http://127.0.0.1:${expectedPort}/health?update-setup=1`, { redirect:"error" }).catch(() => null)
      if (response) {
        const health = await response.json() as { ok?: boolean; busy?: boolean; managedUpdateProtocol?: number }
        if (!health.ok || health.managedUpdateProtocol !== 1 || health.busy !== false) throw new Error("Finish active work before retrying desktop setup")
        reuseRunningService = true
      }
    }
  } else {
    // Refuse both recorded and unrecorded legacy services before copying anything.
    desktopProgress("Checking startup registration and the local port…")
    const launch = createServiceLaunchSpec({ homeDirectory: home, entrypoint: path.join(source, "bin", "stillon") })
    const serviceFile = target.platform === "darwin" ? getMacosServicePaths(home).plistPath : getWindowsServicePaths(launch).taskXml
    const query = target.platform === "darwin"
      ? await runServiceCommand("/bin/launchctl", ["print", `gui/${process.getuid!()}/com.bzbj.stillon`])
      : await runServiceCommand("schtasks.exe", ["/Query", "/TN", "StillOn"])
    if (await exists(path.join(root, "deployment.json")) || await exists(serviceFile) || query.code === 0) {
      throw new Error("An existing StillOn installation was found. Open its workspace to update, or migrate its source customizations before switching to the desktop package. It has not been replaced.")
    }
    const port = options.port ?? 3210
    await requireFreePort(port)
    if (await preserveUnregisteredProfile(profileHome(home), root, message => {
      desktopStep("plan restore")
      desktopStep("profile")
      desktopProgress(message)
    })) await requireFreePort(port)
    const direct = stagedWindowsRuntime(source, root)
    const runtime = direct ? source : path.join(root, "releases", `desktop-${sourceBundle.buildId}-${randomUUID()}`)
    desktopProgress("Preparing the StillOn runtime…")
    if (direct) desktopStep("direct")
    else {
      desktopStep("copy")
      await copyBundle(source, runtime, sourceBundle, desktopProgress, desktopStep)
    }
    install = { schema: 1, runtime, phase: "staged" }
    await atomicJson(marker, install)
  }
  const port = options.port ?? 3210
  desktopStep("prepare")
  desktopProgress("Checking the optional Connect component…")
  let componentWarning = ""
  await prepareRuntimeTransport(install.runtime, { homeDirectory: home, installerSource: installerSource(source), report(message) {
    desktopProgress(message)
    if (message.includes("not ready")) componentWarning = " Connect needs attention in Remote access settings."
  } })
  if (target.platform === "win32") {
    desktopProgress("Checking Windows PowerShell for the current user…")
    const check = await runServiceCommand("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"]).catch(() => null)
    if (!check || check.code !== 0) throw new Error("Windows PowerShell could not start. Ask your administrator to check application restrictions, then retry setup.")
  }
  desktopStep("starting")
  desktopProgress(reuseRunningService ? "Resuming setup with the registered service…" : "Starting the StillOn background service…")
  if (!reuseRunningService) await requireFreePort(port)
  if (!reuseRunningService) await manageService("install", {
    responsibleExecutable: target.platform === "darwin" ? await installAgentHelper(install.runtime, home) : undefined,
    executable: path.join(install.runtime, bunRelativePath(target.platform)),
    entrypoint: path.join(install.runtime, "bin", "stillon"), homeDirectory: home,
    port, host: "127.0.0.1", pathEnvironment: desktopPath(home), recordInstallation: true })
  desktopStep("verifying")
  desktopProgress("Waiting for the local service to respond…")
  // The first native PowerShell launch on Windows ARM can still be warming up
  // before a watchdog log exists. Keep a bounded first-start wait, without
  // reinstalling, weakening identity checks, or retrying an unhealthy service.
  await waitUntil(async () => {
    try {
      const response = await localFetch(`http://127.0.0.1:${port}/health?update-setup=1`)
      const data = await response.json() as { ok?: boolean; busy?: boolean; managedUpdateProtocol?: number; runtimeProfile?: string }
      return response.ok && data.ok === true && data.busy === false && data.managedUpdateProtocol === 1 && data.runtimeProfile === "prod"
    } catch { return false }
  }, DESKTOP_WAIT_MS).catch(error => { throw new Error("Local service did not become ready. Check startup permissions and service logs. " + error.message) })
  desktopProgress("Enabling managed updates and verifying StillOn…")
  await setupManagedUpdates(root)
  await waitForDesktopSetup(root)
  await saveDesktopReceipt(await json<UpdateDeployment>(path.join(root, "deployment.json")))
  await atomicJson(marker, { ...install, phase: "installed" })
  desktopProgress(`Setup complete. Open http://127.0.0.1:${port} in your browser.${componentWarning}`)
  if (options.open !== false) await openBrowser(port)
}

/** Stop only a desktop-owned managed installation; preserve all user data. */
export async function uninstallDesktop() {
  const directory = updateRoot()
  if (await desktopTransitionPending(directory)) throw new Error("Wait for desktop migration or recovery before uninstalling.")
  if (!await exists(path.join(directory, "desktop.json"))) return
  const root = await realpath(directory)
  const { deployment } = await verifyOwnedDeployment(root)
  const receipt = await verifyDesktopReceipt(root)
  // Capture both verified native identities before deleting their task files.
  // Task Scheduler /End alone can leave an updater console holding this folder.
  const updaterCommand = deployment.platform === "win32" && receipt.updaterFile ? await windowsServiceCommand(receipt.updaterFile) : null
  const serviceCommand = deployment.platform === "win32" ? await windowsServiceCommand(receipt.service.serviceFile) : null
  if (await leaseAlive(root)) throw new Error("Wait for the current update to finish before uninstalling")
  if (await exists(path.join(root, "request.json"))) throw new Error("Wait for the queued update to finish before uninstalling")
  if (await exists(path.join(root, "state.json")) && !FINISHED_PHASES.has((await json<UpdateState>(path.join(root, "state.json"))).phase)) {
    throw new Error("Finish update recovery before uninstalling")
  }
  const runner = await json<UpdateRunnerStatus>(path.join(root, "runner.json"))
  const live = await appStatus(deployment)
  if (live) {
    if (live.updateInstance !== runner.instance) throw new Error("Another application owns the StillOn port")
    await appCommand(deployment, runner.secret, "check")
    await pauseManagedServer(deployment)
  }
  const managed = { ...deployment.launch, args: [deployment.controller, "serve", root], workingDirectory: root, environmentFile: undefined }
  const context = { launch: managed, run: runServiceCommand, log: console.log, warn: console.warn }
  if (deployment.platform === "win32") {
    // /Delete removes future scheduling without interrupting a running process.
    // Keep its encoded parent alive until the ownership-checked tree stop:
    // /End first can orphan children and lose that command identity.
    if (updaterCommand) assertCommandSucceeded("Remove updater", await runServiceCommand("schtasks.exe", ["/Delete", "/TN", UPDATE_TASK, "/F"]))
    assertCommandSucceeded("Remove application task", await runServiceCommand("schtasks.exe", ["/Delete", "/TN", WINDOWS_TASK_NAME, "/F"]))
    if (updaterCommand) await stopWindowsEncodedProcesses(updaterCommand)
    await stopWindowsEncodedProcesses(serviceCommand!)
    await resolveServiceBackend("win32").uninstall(context)
  } else {
    if (receipt.updaterFile) {
      const domain = `gui/${process.getuid!()}`
      const result = await runServiceCommand("/bin/launchctl", ["bootout", `${domain}/${UPDATE_AGENT}`])
      if (![0, 3, 113].includes(result.code ?? -1)) assertCommandSucceeded("Unload updater", result)
      await unlink(path.join(deployment.launch.homeDirectory, "Library", "LaunchAgents", `${UPDATE_AGENT}.plist`)).catch((error) => { if (error.code !== "ENOENT") throw error })
    }
    await resolveServiceBackend("darwin").uninstall(context)
  }
  if (deployment.platform === "darwin") await rm(agentDirectory(deployment.launch.homeDirectory), { recursive: true, force: true })
  // Retain runtimes and recovery records under a distinct inactive directory.
  // A later fresh install can reuse ~/.stillon without reviving old supervisors.
  const retired = `${root}-uninstalled-${Date.now()}`
  // Windows may retain a stopped service's directory handle briefly. Keep the
  // intact installation if it cannot be retired; never delete it as a fallback.
  for (let attempt = 0; ; attempt++) {
    try { await rename(root, retired); break } catch (error) {
      if (deployment.platform !== "win32" || attempt >= 20 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
      await Bun.sleep(250)
    }
  }
  console.log("StillOn background services removed. Your chats, themes, skins and settings were preserved.")
}

export async function desktopMain(args = process.argv.slice(2)) {
  const source = path.resolve(import.meta.dir, "..", "..", "..")
  if (args[0] === "--verify" && args.length === 1) {
    const bundle = await verifyBundle(source, updateTarget())
    console.log(JSON.stringify({ version: bundle.version, buildId: bundle.buildId, platform: bundle.platform, architecture: bundle.architecture }))
    return
  }
  if (args[0] === "--uninstall" && args.length === 1) return uninstallDesktop()
  if (args.includes("--migrate") && args.includes("--update")) throw new Error("Choose either migration or upgrade.")
  if (args.some((arg) => !["--no-open", "--migrate", "--update"].includes(arg))) throw new Error("Usage: desktop [--no-open] [--migrate | --update] | --verify | --uninstall")
  const lock = `${updateRoot()}.desktop-lock`
  await mkdir(path.dirname(lock), { recursive: true, mode: 0o700 })
  try { await mkdir(lock, { mode: 0o700 }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    if (await leaseAlive(lock) || Date.now() - (await stat(lock)).mtimeMs < 5_000) throw new Error("StillOn is already starting. Please wait a moment.")
    await rename(lock, `${lock}-interrupted-${randomUUID()}`)
    await mkdir(lock, { mode: 0o700 })
  }
  const token = randomUUID()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) =>
    request.headers.get("authorization") === `Bearer ${token}` ? new Response(token) : new Response(null, { status: 403 }) })
  await atomicJson(path.join(lock, "lease.json"), { port: server.port, token })
  try { await launchDesktop(source, { open: !args.includes("--no-open"), migrate: args.includes("--migrate"), update: args.includes("--update") }) }
  finally { server.stop(true); await unlink(path.join(lock, "lease.json")); await rmdir(lock) }
}

// One-off preview upgrade. Leave the running controller, LaunchAgents, tasks
// and profile location intact. Only switch the managed application runtime.
async function upgradeInPlace(source: string, root: string, home: string) {
  desktopStep("plan upgrade")
  await assertPlainDirectory(root)
  const read = <T>(name: string) => json<T>(path.join(root, name + ".json"))
  const d = await read<UpdateDeployment>("deployment")
  const target = updateTarget()
  if (d.schema !== 1 || d.platform !== target.platform || d.architecture !== target.architecture ||
      d.root !== root || d.launch.homeDirectory !== home || d.dataRoot !== path.join(profileHome(home), ".stillon") ||
      !Number.isInteger(d.port) || d.port < 1 || d.port > 65535) throw Error("Check the active StillOn installation and profile.")
  await assertPlainDirectory(d.dataRoot)
  const logs = path.join(d.dataRoot, "data", "transcripts")
  await assertPlainDirectory(logs)
  const chats = async () => new Set((await readdir(logs)).filter(name => name.endsWith(".jsonl")))
  const bundle = await verifyBundle(source, target)
  let completed = false
  await withWorkerLease(d, async () => {
    const old = await read<UpdateControl>("control")
    const runner = await read<UpdateRunnerStatus>("runner")
    const health = await appStatus(d)
    if (old.paused || runner.stopped || runner.error || runner.runtime !== old.runtime ||
        !health?.ok || health.updateProtocol !== 1 || !runner.instance || !runner.secret ||
        health.updateInstance !== runner.instance || !health.version ||
        health.version !== (await json<{version:string}>(path.join(old.runtime, "package.json"))).version)
      throw Error("Start the existing StillOn service and wait until your workspace opens before upgrading.")
    if (health.version === bundle.version) { completed = true; return }
    if (!newerRelease(bundle.version, health.version)) throw Error("A newer version is already running.")
    await appCommand(d, runner.secret, "check")
    const before = await chats()
    desktopProgress("Preparing StillOn " + bundle.version + ". Keeping your service settings and conversations…")
    await checkUnpackSpace(root, Object.values(bundle.files).reduce((total, file) => total + file.size, 0))
    const request = await enqueueUpdate(d, bundle.version)
    await claimRequest(d)
    if ((await read<UpdateState>("state")).id !== request.id) throw Error("Another update is pending.")
    const effects = realUpdateEffects(d)
    const engine = new UpdateEngine(d, { ...effects,
      async prepare(state) {
        if (state.id !== request.id || state.oldRuntime !== old.runtime || state.newRuntime !== request.newRuntime)
          throw Error("Installation changed during startup.")
        desktopStep("copy")
        await copyBundle(source, state.newRuntime, bundle, desktopProgress, desktopStep)
        desktopStep("prepare")
        await prepareRuntimeTransport(state.newRuntime, { homeDirectory: home, localAppDataDirectory: d.launch.localAppDataDirectory,
          installerSource: installerSource(source), legacyRuntime: old.runtime, report: desktopProgress })
        desktopProgress("Testing the new version before restarting…")
        await probeRuntime(d, state.newRuntime, path.join(root, "transactions", state.id))
        await verifyBundle(state.newRuntime, target)
        const file = path.join(root, "build-manifests.json")
        const base = await exists(file) ? await json<Record<string, unknown>>(file) : {}
        base[state.newRuntime] = await manifest(path.join(state.newRuntime, "dist"))
        await atomicJson(file, base)
      },
      async beforePause() {
        await onlinePreflight(d)
        if ((await read<UpdateControl>("control")).runtime !== old.runtime ||
            (await read<UpdateRunnerStatus>("runner")).instance !== runner.instance) throw Error("Running service changed.")
        await appCommand(d, runner.secret, "check")
        desktopStep("pausing")
        desktopProgress("Backing up your data and restarting StillOn…")
      },
      async pause(options) {
        await effects.pause(options)
        desktopStep("backing-up")
      },
      async resume(runtime) {
        desktopStep(runtime === old.runtime ? "rolling-back" : "starting")
        await effects.resume(runtime)
      },
      async verify(runtime) {
        desktopStep("verifying")
        desktopProgress(runtime === old.runtime ? "Checking the restored version…" : "Checking your new workspace and conversations…")
        await effects.verify(runtime)
        if (runtime === request.newRuntime) {
          const after = await chats()
          if (![...before].every(name => after.has(name))) throw Error("A conversation file is missing.")
        }
      }
    })
    await engine.execute()
    const state = await read<UpdateState>("state")
    if (state.id !== request.id || state.phase !== "succeeded") throw Error(state.phase + ": " + (state.error || "Check upgrade status."))
    completed = true
  })
  if (!completed) throw Error("An update is already running. Try again later.")
  return d.port
}
