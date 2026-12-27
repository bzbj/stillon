import { FolderTree, ListChecks, X } from "lucide-react"
import { useEffect, useState } from "react"
import type { QuickCommand } from "../../shared/quick-commands"
import type { SidebarProjectGroup } from "../../shared/types"
import { workspaceSuggestion, conversationCount, deferOrganization } from "../lib/workspaceSuggestion"

function saved(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

export function WorkspaceSetup({ project, setup, organize, onRun, disabled }: {
  project: SidebarProjectGroup
  setup?: QuickCommand
  organize?: QuickCommand
  onRun: (projectId: string, action: QuickCommand) => void
  disabled: boolean
}) {
  const id = project.groupKey
  const count = conversationCount(project)
  const [entryMissing, setEntryMissing] = useState(false)
  const [hidden, setHidden] = useState(false)
  const setupKey = "stillon.setup.dismissed." + id
  const organizeKey = "stillon.organize.next." + id
  useEffect(() => {
    if (count !== 0) return
    const controller = new AbortController()
    void fetch("/api/projects/" + encodeURIComponent(id) + "/schedules?entry=1", {signal:controller.signal, cache:"no-store"})
      .then(async r => { if (r.ok) setEntryMissing((await r.json()).missing === true) }).catch(() => {})
    return () => controller.abort()
  }, [id, count])
  const choice = workspaceSuggestion(count, entryMissing && !saved(setupKey), Number(saved(organizeKey)))
  if (hidden || !choice) return null
  const action = choice === "setup" ? setup : organize
  if (!action) return null
  const Icon = choice === "setup" ? ListChecks : FolderTree
  const label = choice === "setup" ? "Set Up Workspace" : "Organize Workspace"
  function dismiss() {
    setHidden(true)
    if (choice === "organize") deferOrganization(id, count)
    else {
      try { localStorage.setItem(setupKey, "1") } catch { /* Still hide this visit. */ }
    }
  }
  return <div className="flex items-center justify-center text-[13px] text-muted-foreground">
    <button type="button" className="flex items-center gap-1.5 rounded-lg px-2 py-2 hover:bg-muted disabled:opacity-50"
      disabled={disabled} title={action.description} onClick={() => onRun(id, action)}><Icon className="size-4"/>{label}</button>
    <button type="button" className="rounded-lg p-1.5 hover:bg-muted" aria-label={"Dismiss " + label}
      onClick={dismiss}><X className="size-3.5"/></button>
  </div>
}
