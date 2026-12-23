import { FolderTree, ListChecks, Moon, X } from "lucide-react"
import { useEffect, useState } from "react"
import type { QuickCommand } from "../../shared/quick-commands"
import type { SidebarProjectGroup } from "../../shared/types"
import type { ProjectSchedulesSnapshot } from "../../shared/schedules"
import { dreamingLabel, isDreaming } from "../../shared/workspace-care"
import type { StillOnSocket } from "../app/socket"
import { workspaceSuggestion, conversationCount, deferOrganization } from "../lib/workspaceSuggestion"
import { DreamingDialog } from "./DreamingDialog"

function saved(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}

export function WorkspaceSetup({ project, setup, organize, onRun, disabled, socket, onEnabled }: {
  project: SidebarProjectGroup
  setup?: QuickCommand
  organize?: QuickCommand
  onRun: (projectId: string, action: QuickCommand) => void
  disabled: boolean
  socket: StillOnSocket
  onEnabled: () => void
}) {
  const id = project.groupKey
  const count = conversationCount(project)
  const [dialog, setDialog] = useState(false)
  const [available, setAvailable] = useState<boolean>()
  const [entryMissing, setEntryMissing] = useState(false)
  const [hidden, setHidden] = useState(false)
  const setupKey = "stillon.setup.dismissed." + id
  const dreamKey = "stillon.dreaming.dismissed." + id
  const organizeKey = "stillon.organize.next." + id
  const showDream = count >= 20 && !saved(dreamKey)
  useEffect(() => {
    if (count !== 0) return
    const controller = new AbortController()
    void fetch("/api/projects/" + encodeURIComponent(id) + "/schedules?entry=1", {signal:controller.signal, cache:"no-store"})
      .then(async r => { if (r.ok) setEntryMissing((await r.json()).missing === true) }).catch(() => {})
    return () => controller.abort()
  }, [id, count])
  useEffect(() => {
    if (!showDream) return
    return socket.subscribe<ProjectSchedulesSnapshot>({type:"project-schedules",projectId:id}, snapshot => {
      if (snapshot.projectId === id) setAvailable(snapshot.available && !snapshot.schedules.some(isDreaming))
    })
  }, [showDream, id, socket])
  const choice = workspaceSuggestion(count, entryMissing && !saved(setupKey), Number(saved(organizeKey)), showDream && !!available)
  function dismiss(kind: "setup" | "organize" | "dreaming") {
    setHidden(true)
    try {
      if (kind === "organize") deferOrganization(id, count)
      else localStorage.setItem(kind === "setup" ? setupKey : dreamKey, "1")
    } catch { /* Still hide this visit. */ }
  }
  if (dialog) return <DreamingDialog projectId={id} title={project.title} onClose={() => setDialog(false)}
    onEnabled={() => { dismiss("dreaming"); setDialog(false); onEnabled() }}/>
  if (hidden || !choice || (showDream && available === undefined)) return null
  const action = choice === "setup" ? setup : organize
  if (choice !== "dreaming" && !action) return null
  const Icon = choice === "setup" ? ListChecks : choice === "organize" ? FolderTree : Moon
  const label = choice === "setup" ? "Set Up Workspace" : choice === "organize" ? "Organize Workspace" : `Set Up ${dreamingLabel}`
  return <div className="flex items-center justify-center text-[13px] text-muted-foreground">
    <button type="button" className="flex items-center gap-1.5 rounded-lg px-2 py-2 hover:bg-muted disabled:opacity-50"
      disabled={disabled} title={choice === "dreaming" ? "Choose when to review your workspace" : action?.description}
      onClick={() => {
        if (choice === "dreaming") { setDialog(true); return }
        onRun(id, action!)
      }}><Icon className="size-4"/>{label}</button>
    <button type="button" className="rounded-lg p-1.5 hover:bg-muted" aria-label={"Dismiss " + label}
      onClick={() => dismiss(choice)}><X className="size-3.5"/></button>
  </div>
}
