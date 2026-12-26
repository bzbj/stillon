import { DesktopIssue, desktopFailureStep } from "./desktop-errors"
import { profileHome } from "../windows-storage"
import { retryDesktopSetup } from "./setup-retry"
import { checkDesktopListener, retireObsoleteRequest, desktopUpgradeRequested, originalProfile, checkSourceRegistration, ensureDesktopReady, installKind, preserveUnregisteredProfile, requireFreePort } from "./desktop-state"
import { installAgentHelper, agentDirectory } from "../service/macos-agent"
import { cliFallbackPath, mergeSearchPaths } from "../cli-environment"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { realpath, rename, rm, unlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createServiceLaunchSpec, manageService, resolveServiceBackend, runServiceCommand } from "../service"
import { getMacosServicePaths } from "../service/macos"
import { getWindowsServicePaths, WINDOWS_TASK_NAME, windowsWatchdogBlocked } from "../service/windows"
import { assertCommandSucceeded } from "../service/types"
import { appCommand, appStatus, leaseAlive, localFetch, pauseManagedServer, waitUntil } from "../updater/control"
import { setupManagedUpdates } from "../updater/cli"
import { assertPlainDirectory, atomicJson, exists, inside, json } from "../updater/files"
import { desktopTransitionPending, FINISHED_PHASES, newerRelease, updateRoot, updateTarget, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "../updater/model"
import { UPDATE_AGENT, UPDATE_TASK } from "../updater/native"
import { stopWindowsEncodedProcesses } from "../updater/processes"
import { captureServiceRegistration, hashServiceFile, verifyServiceRegistration, windowsServiceCommand, windowsServiceHash, type ServiceRegistration } from "../updater/registration"
import type { SetupState } from "../updater/setup"
import { withDesktopLease } from "../updater/lease"
import { captureKnownServices, requestDesktopTransition, resumeInterruptedDesktopTransition } from "./transition"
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
  await assertPlainDirectory(releases)
  await assertPlainDirectory(control.runtime)
  if (path.relative(await realpath(control.runtime), control.runtime)) throw Error("StillOn cannot verify the active program directory.")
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
  desktopStep("check")
  desktopProgress("Checking the current installation and permissions…")
  const target = updateTarget()
  const home = os.homedir()
  let root = updateRoot()
  if (await exists(path.join(root, "deployment.json"))) root = await realpath(root)
  const marker = path.join(root, "desktop.json")
  let postponed = false
  async function transition(verified?: RuntimeBundle, active?: RuntimeBundle) {
    desktopProgress(verified && active ? `Preparing StillOn ${active.version} → ${verified.version}…` : "Preparing the StillOn update…")
    desktopStep(verified ? "plan upgrade" : "plan resume")
    const pending = await requestDesktopTransition(source, root, desktopProgress, verified, desktopStep, active,
      Boolean(options.update && verified && active && newerRelease(verified.version, active.version)))
    if (!verified && pending.reuseProfile) desktopStep("reuse")
    const result = await waitForDesktopTransition(root, { step: desktopStep, expectedId: pending.id, announceReady: false,
      resumeWorker: () => resumeInterruptedDesktopTransition(root, pending, desktopProgress),
      previousFailureAt: pending.phase === "recovery-required" ? pending.updatedAt : undefined })
    if (result === "postponed") { postponed = true; return }
    if (!verified) return
    await confirmDesktopTarget(root, pending.newRuntime, verified)
    desktopProgress(`StillOn ${verified.version} is ready.`)
    if (options.open !== false) await openBrowser((await json<UpdateDeployment>(path.join(root, "deployment.json"))).port)
  }
  // Re-evaluate the caller's package after finishing earlier work. Its target
  // may be newer than the transaction we just joined.
  if (await desktopTransitionPending(root)) await transition()
  if (postponed) return
  const kind = await installKind(root)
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
    const installedVersion = validateBundle(await json(path.join(control.runtime, BUNDLE_FILE)), deployment).version
    const incomingVersion = validateBundle(await json(path.join(source, BUNDLE_FILE)), target).version
    const upgrade = desktopUpgradeRequested(installedVersion, incomingVersion, options.update)
    if (deployment.platform !== target.platform || deployment.launch.homeDirectory !== home ||
        deployment.dataRoot !== path.join(profileHome(home), ".stillon")) throw new Error("This service belongs to a different installation.")
    let setup = await exists(path.join(root, "setup.json")) ? await json<SetupState>(path.join(root, "setup.json")) : null
    if (!setup || setup.phase === "enabled") await checkDesktopListener(deployment, control, installedVersion)
    desktopProgress(`Checking StillOn ${installedVersion} and installer ${incomingVersion}…`)
    const incoming = await verifyBundle(source, target)
    const active = source === control.runtime ? incoming : await verifyBundle(control.runtime, deployment)
    if (active.version !== installedVersion || incoming.version !== incomingVersion) throw Error("The installation changed during verification. Reopen StillOn.")
    if (setup && setup.phase !== "enabled") {
      desktopProgress("Checking the original StillOn background service…")
      await retryDesktopSetup(deployment, control, active, desktopProgress)
      setup = await waitForDesktopSetup(root)
    }
    // A crash can happen after verified setup but before publishing the receipt.
    if (setup?.phase === "enabled" && (await json<DesktopInstallation>(marker)).phase === "staged" &&
        !await exists(path.join(root, "desktop-receipt.json"))) {
      await captureKnownServices(deployment)
      await saveDesktopReceipt(deployment)
    }
    if (!setup || setup.phase === "enabled") {
      await retireObsoleteRequest(deployment, control, active.version, desktopProgress)
      const runner = await ensureDesktopReady(deployment, control, {
        receipt: async () => (await verifyDesktopReceipt(root)).service, progress: desktopProgress, version: active.version,
      })
      if (upgrade || (options.update && process.platform === "win32" && process.env.STILLON_MOVE_PROFILE)) return transition(incoming, active)
      await atomicJson(marker, { schema: 1, runtime: runner.runtime, phase: "installed" } satisfies DesktopInstallation)
      if (options.open !== false) await openBrowser(deployment.port)
      return
    }
    throw new Error(setup.error ?? "StillOn setup or recovery is pending. Complete recovery before starting another installation.")
  }
  desktopProgress("Verifying installer files…")
  const sourceBundle = await verifyBundle(source, target)
  if (await exists(path.join(root, "deployment.json"))) {
    if (!options.migrate && !options.update) throw new Error("A source installation was found. Reopen StillOn and choose Migrate to installer version. Chats and settings are kept; source edits remain in the previous runtime.")
    return transition(sourceBundle)
  }
  let reuseRunningService = false
  let upgradeAfterSetup = false
  let stagedBundle = sourceBundle
  let install: DesktopInstallation
  if (await exists(marker)) {
    install = await json<DesktopInstallation>(marker)
    inside(path.join(root, "releases"), path.relative(path.join(root, "releases"), install.runtime))
    if (install.schema !== 1 || install.phase !== "staged") throw Error("Desktop setup changed. Reopen StillOn.")
    await assertPlainDirectory(install.runtime)
    stagedBundle = install.runtime === source ? sourceBundle : await verifyBundle(install.runtime, target)
    upgradeAfterSetup = desktopUpgradeRequested(stagedBundle.version, sourceBundle.version, options.update)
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
  const windowsWatchdogId = target.platform === "win32" && !reuseRunningService ? randomUUID() : undefined
  if (!reuseRunningService) await manageService("install", {
    windowsWatchdogId,
    responsibleExecutable: target.platform === "darwin" ? await installAgentHelper(install.runtime, home) : undefined,
    executable: path.join(install.runtime, bunRelativePath(target.platform)),
    entrypoint: path.join(install.runtime, "bin", "stillon"), homeDirectory: home,
    port, host: "127.0.0.1", pathEnvironment: desktopPath(home), recordInstallation: true })
  desktopStep("verifying")
  desktopProgress("Waiting for the local service to respond…")
  // The first native PowerShell launch on Windows ARM can still be warming up
  // before a watchdog log exists. Keep a bounded first-start wait, without
  // reinstalling, weakening identity checks, or retrying an unhealthy service.
  const firstLaunch = windowsWatchdogId ? createServiceLaunchSpec({ homeDirectory: home, windowsWatchdogId }) : undefined
  await waitUntil(async () => {
    if (firstLaunch && await windowsWatchdogBlocked(firstLaunch))
      throw new DesktopIssue("startup-blocked", "Windows could not start StillOn. Check service.watchdog.log before retrying.")
    try {
      const response = await localFetch(`http://127.0.0.1:${port}/health?update-setup=1`)
      const data = await response.json() as { ok?: boolean; busy?: boolean; managedUpdateProtocol?: number; runtimeProfile?: string }
      return response.ok && data.ok === true && data.busy === false && data.managedUpdateProtocol === 1 && data.runtimeProfile === "prod"
    } catch { return false }
  }, DESKTOP_WAIT_MS).catch(error => {
    if (error instanceof DesktopIssue) throw error
    throw new DesktopIssue("startup-blocked", "Local service did not become ready. Check startup permissions and service logs. " + error.message)
  })
  desktopProgress("Enabling managed updates and verifying StillOn…")
  await setupManagedUpdates(root)
  await waitForDesktopSetup(root)
  await saveDesktopReceipt(await json<UpdateDeployment>(path.join(root, "deployment.json")))
  const runtime = await realpath(install.runtime)
  await atomicJson(marker, { ...install, runtime, phase: "installed" })
  await confirmDesktopTarget(root, runtime, stagedBundle)
  // A previous package can be staged without any managed controller yet.
  // Finish that setup first, then fulfill this launcher's confirmed request.
  if (upgradeAfterSetup) return transition(sourceBundle, stagedBundle)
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
  try {
    await withDesktopLease(lock, () => launchDesktop(source, {
      open: !args.includes("--no-open"), migrate: args.includes("--migrate"), update: args.includes("--update"),
    }), { waitMs: DESKTOP_WAIT_MS, onWait: () => {
      desktopStep("in-progress")
      desktopProgress("Another StillOn installer is running. Waiting for it to finish…")
    } })
  } catch (error) {
    const step = desktopFailureStep(error)
    if (step) desktopStep(step)
    throw error
  }
}

/** The worker's result alone cannot acknowledge a different requested build. */
export async function confirmDesktopTarget(root: string, expectedRuntime: string, expected: RuntimeBundle) {
  const { deployment, control } = await verifyOwnedDeployment(root)
  const installed = validateBundle(await json(path.join(control.runtime, BUNDLE_FILE)), deployment)
  const marker = await json<DesktopInstallation>(path.join(root,"desktop.json"))
  const runner = await json<UpdateRunnerStatus>(path.join(root,"runner.json"))
  if (control.paused || control.validationId || control.runtime !== expectedRuntime || !isDeepStrictEqual(installed, expected) ||
      marker.phase !== "installed" || marker.runtime !== expectedRuntime ||
      runner.stopped || runner.validationId || runner.runtime !== expectedRuntime || !runner.instance) {
    throw new Error("StillOn could not confirm the requested version is running. Reopen the installer to check the installation.")
  }
  // The controller resumes the application only after the durable commit.
  // Health on its own is also available while the application is read-only.
  await waitUntil(async () => {
    const live = await appStatus(deployment)
    if (!live?.ok || live.port !== deployment.port || live.version !== expected.version ||
        live.updateProtocol !== 1 || live.updateInstance !== runner.instance)
      throw new Error("StillOn could not confirm the running version. Reopen the installer to check the installation.")
    return live.updateReady !== false
  }, 5_000, 100)
  if (!isDeepStrictEqual(await json(path.join(root, "control.json")), control))
    throw Error("The active version changed before the workspace was ready.")
}
