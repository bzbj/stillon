import type { ServiceCommandRunner } from "../service/types"
import { encodeWindowsPowerShell } from "../service/windows"

// Inspect the registered task from the actual setup worker. An administrator
// group SID in a filtered token does not grant the worker write access.
const inspectTask = (task: "StillOn" | "StillOn Updater") => String.raw`
$ErrorActionPreference = 'Stop'
$stage = 'connect'
try {
  $scheduler = New-Object -ComObject Schedule.Service
  $null = $scheduler.Connect()
  $stage = 'descriptor'
  $task = $scheduler.GetFolder('\').GetTask('${task}')
  $sddl = $task.GetSecurityDescriptor(7)
  $stage = 'rules'
  $security = New-Object System.Security.AccessControl.FileSecurity
  $security.SetSecurityDescriptorSddlForm($sddl)
  $rules = $security.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
  $stage = 'identity'
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
  $stage = 'access'
  foreach ($rule in $rules) {
    if ($rule.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
    if (!([int]$rule.FileSystemRights -band 0x50000002)) { continue }
    $sid = $rule.IdentityReference
    if ($rule.AccessControlType -eq 'Deny' -and ($identity.User.Equals($sid) -or $identity.Groups.Contains($sid))) {
      [Console]::WriteLine('denied')
      exit 0
    }
    if ($rule.AccessControlType -eq 'Allow' -and ($identity.User.Equals($sid) -or $principal.IsInRole($sid))) {
      [Console]::WriteLine('allowed')
      exit 0
    }
  }
  [Console]::WriteLine('denied')
} catch {
  [Console]::WriteLine(('check:{0}:{1}:{2}' -f $stage, $_.Exception.GetType().Name, $_.Exception.HResult))
  exit 1
}
`

export class TaskAccessError extends Error {}

export async function checkTaskAccess(run: ServiceCommandRunner, task: "StillOn" | "StillOn Updater" = "StillOn") {
  const result = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodeWindowsPowerShell(inspectTask(task))]).catch(() => null)
  if (result?.code === 0 && !result.signal && result.stdout.trim() === "allowed") return
  const detail = result?.stdout.trim() ?? ""
  const diagnostic = /^check:[a-z]+:[A-Za-z]+:-?[0-9]+$/.test(detail) ? detail : "exit=" + (result?.code ?? "unavailable")
  const reason = detail === "denied" ? "Windows denied write access to" : "Could not verify write access to"
  throw new TaskAccessError(reason + " the " + task + " scheduled task (" + diagnostic + "). Setup stopped before switching services. Check the task permissions for the signed-in account in Task Scheduler and retry setup.")
}
