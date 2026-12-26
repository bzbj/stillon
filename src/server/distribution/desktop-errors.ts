import { TaskAccessError } from "../updater/windows-task-access"
import { UpdateBusyError } from "../updater/control"

export class DesktopIssue extends Error {
  constructor(readonly step: "port-occupied" | "access-blocked" | "recovery-required" | "in-progress" | "startup-blocked", message: string) {
    super(message)
    this.name = "DesktopIssue"
  }
}

/** Native launchers receive a stable milestone. Localized command output is
 * retained for troubleshooting and never decides recovery or ownership. */
export function desktopFailureStep(error: unknown) {
  if (error instanceof DesktopIssue) return error.step
  if (error instanceof UpdateBusyError) return "active-work"
  if (error instanceof TaskAccessError) return "access-blocked"
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === "EACCES" || code === "EPERM") return "access-blocked"
  if (code === "EADDRINUSE") return "port-occupied"
}
