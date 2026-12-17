import { useCallback, useEffect, useState } from "react"
import { RefreshCw } from "lucide-react"
import type { SharedWorkspaceEntry } from "../../shared/connect"
import { Button } from "../components/ui/button"

export function SharedWorkspaceList({ workspaces, currentOrigin }: { workspaces: SharedWorkspaceEntry[]; currentOrigin: string }) {
  return <div className="space-y-3">
    {workspaces.length === 0 && <p className="text-sm text-muted-foreground">No workspaces shared with you.</p>}
    {workspaces.map(workspace => <div key={workspace.id} className="flex items-center gap-4 rounded-xl border p-4">
      <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium">{workspace.name}</p><p className="mt-1 text-xs text-muted-foreground">{workspace.online ? "Online" : "Offline"}</p></div>
      {workspace.accepted && workspace.url === currentOrigin ? <span className="text-xs text-muted-foreground">Current workspace</span> : <a className="shrink-0 text-sm underline" href={workspace.accepted ? `${workspace.url}/_connect/login` : workspace.invitationUrl}>{workspace.accepted ? "Switch" : "Accept invitation"}</a>}
    </div>)}
  </div>
}

function useSharedWorkspaces(remote: boolean) {
  const [workspaces, setWorkspaces] = useState<SharedWorkspaceEntry[] | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const endpoint = remote ? "/_connect/shared-workspaces" : "/api/connect-local/shared-workspaces"
  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    try {
      const response = await fetch(endpoint, { cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) })
      if (!response.ok) throw new Error("Unable to load shared workspaces. Please retry.")
      const result = await response.json()
      if (!Array.isArray(result.sharedWorkspaces)) throw new Error("Unable to load shared workspaces. Please retry.")
      if (!signal?.aborted) { setWorkspaces(result.sharedWorkspaces); setError("") }
    } catch (caught) {
      if (!signal?.aborted) { setWorkspaces(null); setError(caught instanceof Error ? caught.message : "Unable to load shared workspaces. Please retry.") }
    } finally { if (!signal?.aborted) setLoading(false) }
  }, [endpoint])
  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    const timer = window.setInterval(() => void refresh(controller.signal), 30_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [refresh])
  return { workspaces, error, loading, refresh }
}

export function SharedComputerList({ workspaces, currentOrigin }: { workspaces: SharedWorkspaceEntry[]; currentOrigin: string }) {
  const current = workspaces.find(w => w.accepted === true && w.url === currentOrigin)
  if (!current?.hostId) return null
  const siblings = workspaces.filter(w => w.accepted === true && w.hostId === current.hostId)
  if (siblings.length < 2) return null
  return <nav aria-label="Shared workspaces on this computer" className="mb-2 border-b border-border pb-2">
    <h3 className="truncate px-3 py-2 text-xs text-muted-foreground">{current.machineName}</h3>
    {siblings.map(w => w.url === currentOrigin
      ? <span key={w.id} aria-current="page" className="block truncate rounded-lg bg-muted px-3 py-2 text-sm font-medium">{w.workspaceName}</span>
      : <a key={w.id} className="block truncate rounded-lg px-3 py-2 text-sm hover:bg-muted" href={`${w.url}/_connect/login`}>{w.workspaceName}</a>)}
  </nav>
}

export function SharedComputerSidebar() {
  const { workspaces } = useSharedWorkspaces(true)
  return workspaces && <SharedComputerList workspaces={workspaces} currentOrigin={window.location.origin} />
}

export function SharedWorkspacesSettings({ remote }: { remote: boolean }) {
  const { workspaces, error, loading, refresh } = useSharedWorkspaces(remote)
  return <section aria-label="Workspaces shared with me" className="space-y-3 border-t pt-5">
    <div className="flex items-center justify-between gap-3"><h3 className="font-medium">Workspaces shared with me</h3><Button variant="ghost" size="icon" aria-label="Refresh shared workspaces" disabled={loading} onClick={() => void refresh()}><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} /></Button></div>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : workspaces ? <SharedWorkspaceList workspaces={workspaces} currentOrigin={window.location.origin} /> : <p className="text-sm text-muted-foreground">Loading shared workspaces…</p>}
  </section>
}
