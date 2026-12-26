import { windowsUserPathScript } from "../cli-environment"
import { mkdir, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { runServiceCommand } from "../service"
import { waitForServiceToUnload } from "../service/macos"
import { assertCommandSucceeded, type ServiceCommandRunner } from "../service/types"
import { encodeWindowsPowerShell, encodeWindowsTaskXml, escapeWindowsTaskXml } from "../service/windows"
import type { UpdateDeployment } from "./model"

export const UPDATE_TASK = "StillOn Updater"
export const UPDATE_AGENT = "com.bzbj.stillon.updater"
export interface WorkerIdentity { agent: string; task: string; mode: string; file: string }
export const SETUP_WORKER: WorkerIdentity = { agent: "com.bzbj.stillon.setup", task: "StillOn Setup", mode: "setup-worker", file: "setup-task.xml" }
export const DEFAULT_WORKER: WorkerIdentity = { agent: UPDATE_AGENT, task: UPDATE_TASK, mode: "worker", file: "updater-task.xml" }
const xml = escapeWindowsTaskXml
const ps = (value: string) => `'${value.replaceAll("'", "''")}'`

export function windowsUpdaterXml(deployment: UpdateDeployment, user: string, now = new Date(), identity = DEFAULT_WORKER) {
  if (!user.trim()) throw new Error("Missing Windows user identity.")
  // An old updater can still hold worker.log. The desktop recovery worker
  // must be able to start independently to inspect and retire that updater.
  const workerLog = identity.mode === "desktop-worker" ? "desktop-worker.log" : "worker.log"
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `$env:HOME = ${ps(deployment.launch.homeDirectory)}`,
    `$env:USERPROFILE = ${ps(deployment.launch.homeDirectory)}`,
    windowsUserPathScript(deployment.launch.pathEnvironment),
    `Set-Location -LiteralPath ${ps(deployment.root)}`,
    // No console, no caller job/terminal, no recursive self-invocation.
    `$ErrorActionPreference = 'Continue'`,
    `& ${ps(deployment.launch.executable)} ${deployment.launch.environmentFile ? `--env-file ${ps(deployment.launch.environmentFile)}` : "--no-env-file"} ${ps(deployment.controller)} ${ps(identity.mode)} ${ps(deployment.root)} 1>> ${ps(path.win32.join(deployment.root, workerLog))} 2>&1`,
    "exit $LASTEXITCODE",
  ].join("\r\n")
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<RegistrationInfo><Description>Independent StillOn source update and recovery worker.</Description></RegistrationInfo>
<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xml(user)}</UserId></LogonTrigger><TimeTrigger><Repetition><Interval>PT1M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>${now.toISOString()}</StartBoundary><Enabled>true</Enabled></TimeTrigger></Triggers>
<Principals><Principal id="User"><UserId>${xml(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><StartWhenAvailable>true</StartWhenAvailable><AllowStartOnDemand>true</AllowStartOnDemand><Enabled>true</Enabled><Hidden>true</Hidden><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure></Settings>
<Actions Context="User"><Exec><Command>conhost.exe</Command><Arguments>--headless powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodeWindowsPowerShell(command)}</Arguments><WorkingDirectory>${xml(deployment.root)}</WorkingDirectory></Exec></Actions>
</Task>`
}

export function macosUpdaterPlist(deployment: UpdateDeployment, identity = DEFAULT_WORKER) {
  const daily = identity.mode === "worker" && deployment.macosDailyUpdater
  const args = [...(deployment.launch.responsibleExecutable ? [deployment.launch.responsibleExecutable] : []), deployment.launch.executable, ...(deployment.launch.environmentFile ? ["--env-file", deployment.launch.environmentFile] : ["--no-env-file"]), deployment.controller, identity.mode, deployment.root]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${identity.agent}</string>
<key>ProgramArguments</key><array>${args.map((v) => `<string>${xml(v)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(deployment.root)}</string>
<key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(deployment.launch.homeDirectory)}</string><key>STILLON_FALLBACK_PATH</key><string>${xml(deployment.launch.pathEnvironment)}</string><key>STILLON_REFRESH_PATH</key><string>1</string></dict>
<key>RunAtLoad</key><${daily ? "false" : "true"}/><key>StartInterval</key><integer>${daily ? 86400 : 60}</integer>
${deployment.launch.responsibleExecutable ? "<key>ExitTimeOut</key><integer>30</integer>\n" : ""}<key>ProcessType</key><string>${identity.mode === "desktop-worker" ? "Standard" : "Background"}</string>
<key>StandardOutPath</key><string>${xml(path.posix.join(deployment.root, "worker.log"))}</string>
<key>StandardErrorPath</key><string>${xml(path.posix.join(deployment.root, "worker.log"))}</string>
</dict></plist>`
}

export async function installUpdateWorker(deployment: UpdateDeployment, run: ServiceCommandRunner = runServiceCommand, worker = DEFAULT_WORKER) {
  if (deployment.platform === "win32") {
    const identity = await run("whoami.exe", [])
    assertCommandSucceeded("whoami", identity)
    const file = path.join(deployment.root, worker.file)
    await writeFile(file, encodeWindowsTaskXml(windowsUpdaterXml(deployment, identity.stdout.trim(), new Date(), worker)))
    assertCommandSucceeded("Register updater", await run("schtasks.exe", ["/Create", "/TN", worker.task, "/XML", file, "/F"]))
    return
  }
  const domain = `gui/${process.getuid!()}`
  const loaded = await run("/bin/launchctl", ["print", `${domain}/${worker.agent}`])
  if (loaded.signal !== null || ![0, 3, 113].includes(loaded.code ?? -1)) assertCommandSucceeded("Inspect updater", loaded)
  const directory = path.join(deployment.launch.homeDirectory, "Library", "LaunchAgents")
  await mkdir(directory, { recursive: true })
  const file = path.join(directory, `${worker.agent}.plist`)
  await writeFile(file, macosUpdaterPlist(deployment, worker), { mode: 0o600 })
  if (loaded.code === 0 && loaded.signal === null) {
    const service = `${domain}/${worker.agent}`
    assertCommandSucceeded("Unload updater", await run("/bin/launchctl", ["bootout", service]))
    // bootout can return before launchd removes the registration. Bootstrapping
    // in that interval fails with EIO, even though the old worker has exited.
    await waitForServiceToUnload(run, service, {
      now: Date.now,
      sleep: (milliseconds) => Bun.sleep(milliseconds),
      pollIntervalMs: 100,
      timeoutMs: 5_000,
    })
  }
  assertCommandSucceeded("Register updater", await run("/bin/launchctl", ["bootstrap", domain, file]))
}

export async function wakeUpdateWorker(deployment: UpdateDeployment, run: ServiceCommandRunner = runServiceCommand, worker = DEFAULT_WORKER) {
  // Current controllers consume request.json in their existing supervision loop.
  if (deployment.controllerUpdates && worker === DEFAULT_WORKER) return
  const result = deployment.platform === "win32"
    ? await run("schtasks.exe", ["/Run", "/TN", worker.task])
    : await run("/bin/launchctl", ["kickstart", `gui/${process.getuid!()}/${worker.agent}`])
  assertCommandSucceeded("Start independent updater", result)
}

/** Called only by the temporary installer after releasing the transaction lease. */
export async function retireInstaller(deployment: UpdateDeployment, identity: WorkerIdentity) {
  if (identity === DEFAULT_WORKER) throw new Error("Expected a temporary installation task")
  if (deployment.platform === "win32") {
    assertCommandSucceeded("Retire installation task", await runServiceCommand("schtasks.exe", ["/Delete", "/TN", identity.task, "/F"]))
    await unlink(path.join(deployment.root, identity.file)).catch(error => { if (error.code !== "ENOENT") throw error })
  } else {
    const file = path.join(deployment.launch.homeDirectory, "Library", "LaunchAgents", identity.agent + ".plist")
    await unlink(file).catch(error => { if (error.code !== "ENOENT") throw error })
    await runServiceCommand("/bin/launchctl", ["bootout", "gui/" + process.getuid!() + "/" + identity.agent])
  }
}
