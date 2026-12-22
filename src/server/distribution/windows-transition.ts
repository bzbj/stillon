import { getWindowsServicePaths, encodeWindowsPowerShell } from "../service/windows"
import type { ServiceCommandRunner, ServiceLaunchSpec } from "../service/types"
import { checkTaskAccess } from "../updater/windows-task-access"

// The transition worker runs without elevation even when setup was elevated.
// Never silently weaken the registered task or save an unrestorable snapshot.
export function checkRollbackLevel(name: string, xml: string) {
  const levels = [...xml.matchAll(/<RunLevel>\s*([^<]+?)\s*<\/RunLevel>/gi)]
  if (levels.length > 1 || (levels.length && levels[0][1] !== "LeastPrivilege"))
    throw Error("Before upgrading, ask an administrator to review the " + name +
      " task in Task Scheduler. It uses elevated privileges that automatic rollback cannot restore. " +
      "If elevation is not required, clear Run with highest privileges, restart Windows and retry. The current service was not stopped.")
}

export async function checkTransitionAccess(run: ServiceCommandRunner, app: string, updater?: string) {
  checkRollbackLevel("StillOn", app)
  if (updater) checkRollbackLevel("StillOn Updater", updater)
  await checkTaskAccess(run)
  if (updater) await checkTaskAccess(run, "StillOn Updater")
}

// A stopped scheduler task does not guarantee its PowerShell descendants exited.
// Probe existing logs without creating, truncating or writing to them.
export async function waitForLogs(run: ServiceCommandRunner, launch: ServiceLaunchSpec) {
  const paths = getWindowsServicePaths(launch)
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "foreach ($file in @($env:STILLON_OUT_PROBE, $env:STILLON_ERR_PROBE)) {",
    "  for ($i = 0; $i -lt 40; $i++) {",
    "    try {",
    "      $stream = [IO.File]::Open($file, 'Open', 'Write', 'Read')",
    "      $stream.Dispose()",
    "      break",
    "    } catch [IO.FileNotFoundException] { break } catch {",
    "      if ($i -eq 39) { exit 1 }",
    "      Start-Sleep -Milliseconds 125",
    "    }",
    "  }",
    "}",
    "Write-Output 'released'",
  ].join("\r\n")
  const result = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodeWindowsPowerShell(script)], {
    env: { ...process.env, STILLON_OUT_PROBE: paths.stdoutLog, STILLON_ERR_PROBE: paths.stderrLog },
  })
  if (result.code !== 0 || result.signal || result.stdout.trim() !== "released")
    throw Error("Cannot open service.out.log or service.err.log for writing. A previous StillOn process may still be running. Restart Windows and retry.")
}

// Only retire a completed setup whose action matches this installation exactly.
// Leave the definition available for inspection. Never touch unrelated namesakes.
export async function disableCompletedSetup(run: ServiceCommandRunner, expected: string) {
  const query = await run("schtasks.exe", ["/Query", "/TN", "StillOn Setup", "/XML"])
  if (query.code !== 0 || query.signal) return
  const actions = [...query.stdout.matchAll(/<Arguments>([^<]+)<\/Arguments>/gi)]
  if (actions.length !== 1 || actions[0][1].trim() !==
    "--headless powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + expected ||
    !/<Command>conhost\.exe<\/Command>/i.test(query.stdout) ||
    /<Settings>[\s\S]*?<Enabled>false<\/Enabled>/i.test(query.stdout)) return
  const result = await run("schtasks.exe", ["/Change", "/TN", "StillOn Setup", "/Disable"])
  if (result.code !== 0 || result.signal)
    throw Error("Windows could not disable the completed StillOn Setup task. Ask an administrator to disable this legacy task in Task Scheduler and retry. The current service was not stopped.")
}
