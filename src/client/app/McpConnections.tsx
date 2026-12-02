import { useEffect, useState } from "react"
import { Button } from "../components/ui/button"

type Grant = { id: string; clientName: string; workspaceId: string | null; hostId: string | null; hostName?: string | null; workspaceName?: string | null; authorizedAt: number | null; expiresAt: number; scopes: string[] }
const permissions: Record<string, string> = { "workspace:read": "Read workspaces", "conversation:write": "Write conversations", "events:subscribe": "Subscribe to events" }

export function McpConnections({ endpoint }: { endpoint: string }) {
  const [rows, setRows] = useState<Grant[] | null>(null)
  const [revision, refresh] = useState(0)
  const [error, setError] = useState("")
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setRows(null)
    setError("")
    setConfirm(null)
    fetch(endpoint, { signal: controller.signal, cache: "no-store", redirect: "error" })
      .then(async response => {
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (!Array.isArray(data)) throw new Error()
        if (!controller.signal.aborted) setRows(data)
      }).catch(() => { if (!controller.signal.aborted) setError("Unable to load MCP connections.") })
    return () => controller.abort()
  }, [endpoint, revision])
  async function revoke(id: string) {
    setBusy(true)
    setError("")
    try {
      const response = await fetch(endpoint + "/revoke", { method: "POST", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ grantId: id }) })
      if (!response.ok || !(await response.json()).success) throw new Error()
      setRows(items => items?.filter(item => item.id !== id) ?? null)
      setConfirm(null)
    } catch { setError("Unable to revoke access. Please try again.") }
    finally { setBusy(false) }
  }
  return <section aria-label="MCP connections" className="space-y-3">
    <div className="flex items-center justify-between"><h3 className="text-sm font-medium">MCP connections</h3><Button size="sm" variant="ghost" disabled={busy} onClick={() => refresh(value => value + 1)}>Refresh</Button></div>
    {!rows && !error && <p role="status">Loading connections…</p>}
    {rows?.length === 0 && <p className="text-sm text-muted-foreground">No active MCP connections.</p>}
    {rows?.map(row => <div key={row.id} className="space-y-2 rounded-xl border p-4 text-sm">
      <div className="flex items-start justify-between gap-3"><strong className="break-all">{row.clientName}</strong><Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(row.id)}>Revoke access</Button></div>
      <p>{row.workspaceId ? [row.hostName ?? row.hostId, row.workspaceName ?? row.workspaceId].join(" · ") : "Account workspaces"} · {row.scopes.map(scope => permissions[scope] ?? scope).join(", ")}</p>
      <p className="text-xs text-muted-foreground">Authorized {row.authorizedAt ? new Date(row.authorizedAt).toLocaleString() : "· date unavailable"} · Expires {new Date(row.expiresAt).toLocaleString()}</p>
      {confirm === row.id && <div className="space-y-2 border-t pt-2"><p>Revoke this connection for {row.clientName}? It will need authorization again.</p><Button size="sm" variant="destructive" disabled={busy} onClick={() => void revoke(row.id)}>Confirm revocation</Button> <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button></div>}
    </div>)}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>
}
