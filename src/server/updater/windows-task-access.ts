import type { ServiceCommandRunner } from "../service/types"
import { encodeWindowsPowerShell } from "../service/windows"

// Inspect the registered task from the actual setup worker. An administrator
// group SID in a filtered token does not grant the worker write access.
const inspectTask = String.raw`
$ErrorActionPreference = 'Stop'
$scheduler = New-Object -ComObject Schedule.Service
$scheduler.Connect()
$task = $scheduler.GetFolder('\').GetTask('StillOn')
$acl = [System.Security.AccessControl.RawSecurityDescriptor]::new($task.GetSecurityDescriptor(4))
$id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [System.Security.Principal.WindowsPrincipal]::new($id)
if ($null -eq $acl.DiscretionaryAcl) { 'allowed'; exit 0 }
foreach ($ace in $acl.DiscretionaryAcl) {
  if ($ace.AceFlags -band [System.Security.AccessControl.AceFlags]::InheritOnly) { continue }
  if (!($ace -is [System.Security.AccessControl.CommonAce]) -or $ace.IsCallback) { 'unknown'; exit 0 }
  if (!($ace.AccessMask -band 0x50000002)) { continue }
  $sid = $ace.SecurityIdentifier
  if ($ace.AceQualifier -eq 'AccessDenied' -and ($id.User.Equals($sid) -or $id.Groups.Contains($sid))) { 'denied'; exit 0 }
  if ($ace.AceQualifier -eq 'AccessAllowed' -and ($id.User.Equals($sid) -or $principal.IsInRole($sid))) { 'allowed'; exit 0 }
}
'denied'
`

export class TaskAccessError extends Error {}

export async function checkTaskAccess(run: ServiceCommandRunner) {
  const result = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodeWindowsPowerShell(inspectTask)]).catch(() => null)
  if (result?.code === 0 && !result.signal && result.stdout.trim() === "allowed") return
  const reason = result?.stdout.trim() === "denied" ? "Windows denied write access to" : "Could not verify write access to"
  throw new TaskAccessError(reason + " the StillOn scheduled task. Setup stopped before switching services. Check the task permissions for the signed-in account in Task Scheduler and retry setup.")
}
