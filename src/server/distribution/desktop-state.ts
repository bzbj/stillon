import { isDeepStrictEqual } from "node:util"
import { createServer } from "node:net"
import path from "node:path"
import { assertPlainDirectory, atomicJson, copyTree, exists, json } from "../updater/files"
import { FINISHED_PHASES, newerRelease, desktopTransitionPending, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "../updater/model"
import { appStatus, leaseAlive, waitUntil } from "../updater/control"
import { runServiceCommand } from "../service"
import { LAUNCH_AGENT_LABEL, getMacosServicePaths } from "../service/macos"
import { WINDOWS_TASK_NAME, getWindowsServicePaths } from "../service/windows"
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
    probe.once("error", () => reject(new Error(`Port ${port} is unavailable. Close the previous service and retry. No process was stopped.`)))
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

export async function assertRepairIdle(root:string) {
  if (await leaseAlive(root) || await exists(path.join(root, "request.json")) || await desktopTransitionPending(root) ||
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
  if (platform === "win32") {
    assertCommandSucceeded("Start StillOn", await run("schtasks.exe", ["/Run","/TN",WINDOWS_TASK_NAME]))
  } else {
    const domain = "gui/" + process.getuid!()
    const target = domain + "/" + LAUNCH_AGENT_LABEL
    const loaded = await run("/bin/launchctl", ["print", target])
    // Neither operation unloads or kills an existing service.
    const args = loaded.code === 0 ? ["kickstart",target] : ["bootstrap",domain,file]
    assertCommandSucceeded("Start StillOn", await run("/bin/launchctl", args))
  }
}

export async function ensureDesktopReady(deployment:UpdateDeployment, control:UpdateControl, options:{
  receipt: () => Promise<ServiceRegistration>
  progress: (message:string) => void
  status?: typeof appStatus
  start?: typeof startRegisteredService
  timeout?: number
}) {
  const {root,port} = deployment
  const status = options.status ?? appStatus
  async function inspect() {
    const health = await status(deployment)
    if (!health) return null
    const runner = await json<UpdateRunnerStatus>(path.join(root,"runner.json"))
    if (!health.ok || health.port !== port || !runner.instance || health.updateInstance !== runner.instance ||
        runner.stopped || runner.runtime !== control.runtime) {
      throw new Error(`Cannot confirm ownership of port ${port}. No service was replaced.`)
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
  const latest = await json<UpdateControl>(path.join(root,"control.json"))
  if (latest.paused !== false || latest.runtime !== control.runtime) throw new Error("The active version changed during repair. Reopen StillOn.")
  options.progress("Repairing startup: starting the verified StillOn service without reinstalling…")
  await (options.start ?? startRegisteredService)(deployment,receipt)
  let ready: UpdateRunnerStatus | null = null
  await waitUntil(async () => !!(ready = await inspect()), options.timeout ?? 60000).catch(error => {
    throw new Error("Could not confirm the repaired service. Check startup logs and retry. " + error.message)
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
  if (original.platform !== "win32" || current.platform !== original.platform ||
      original.serviceFile !== current.serviceFile || original.serviceHash !== current.serviceHash ||
      original.nativeHash !== current.nativeHash || !isDeepStrictEqual(original.launch, current.launch)) {
    throw new Error("Original service registration changed. Review service settings before retrying.")
  }
}
