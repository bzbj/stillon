import { ListChecks, X } from "lucide-react"
import { useState } from "react"
import type { QuickCommand } from "../../shared/quick-commands"
import type { SidebarProjectGroup } from "../../shared/types"

export function WorkspaceSetup({ project, action, onRun, disabled }: {
  project: SidebarProjectGroup
  action: QuickCommand
  onRun: (projectId: string, action: QuickCommand) => void
  disabled: boolean
}) {
  const key = "stillon.setup.dismissed." + project.groupKey
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(key) === "1" } catch { return false }
  })
  if (dismissed || project.chats.length || project.archivedChats?.length ||
    project.chatPage?.total || project.chatPage?.archivedTotal || project.previewChats.length || project.olderChats.length) return null
  return <div className="ml-auto flex shrink-0 items-center text-[13px] text-muted-foreground">
    <button type="button" className="flex items-center gap-1.5 rounded-lg px-2 py-2 hover:bg-muted disabled:opacity-50"
      disabled={disabled} title={action.description} onClick={() => onRun(project.groupKey, action)}>
      <ListChecks className="size-4" />Set Up Workspace
    </button>
    <button type="button" className="rounded-lg p-1.5 hover:bg-muted" aria-label="Dismiss workspace setup" onClick={() => {
      setDismissed(true)
      try { localStorage.setItem(key, "1") } catch { /* session only */ }
    }}><X className="size-3.5" /></button>
  </div>
}
