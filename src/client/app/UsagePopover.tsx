import { useEffect, useState } from "react"
import { Gauge, RefreshCw } from "lucide-react"
import type { SubscriptionUsageSnapshot } from "../../shared/types"
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover"
import { formatUsagePercent, getRemainingUsagePercent } from "../lib/usagePercent"
import type { StillOnState } from "./useStillOnState"

type Props = { socket?: StillOnState["socket"] }
const periods = [
  { id: "five_hour", label: "5 hours", minutes: 300 },
  { id: "weekly", label: "Weekly", minutes: 10080 },
] as const

export function UsageComparison({ snapshot }: { snapshot: SubscriptionUsageSnapshot }) {
  return <table className="w-full table-fixed text-sm tabular-nums">
    <thead><tr className="text-xs text-muted-foreground">
      <th scope="col"><span className="sr-only">Provider</span></th>
      {periods.map(p => <th key={p.id} scope="col" className="text-right font-normal">{p.label}</th>)}
    </tr></thead>
    <tbody>{(["codex", "claude"] as const).map(id => {
      const provider = snapshot.providers.find(p => p.provider === id)
      return <tr key={id}>
        <th scope="row" className="py-2 text-left font-medium">{id === "codex" ? "Codex" : "Claude"}</th>
        {periods.map(period => {
          const quota = provider?.windows.find(w => w.id === period.id)
          const left = provider?.status === "available" && quota &&
            (quota.windowMinutes == null || quota.windowMinutes === period.minutes) &&
            (quota.resetsAt == null || quota.resetsAt > Date.now())
            ? getRemainingUsagePercent(quota.usedPercent) : null
          return <td key={period.id} className="pl-3 text-right">
            {left === null ? <span className="text-muted-foreground" aria-label="Unavailable">—</span> : <>
              {formatUsagePercent(left)}
              <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                <div className={left <= 10 ? "h-full bg-amber-500" : "h-full bg-emerald-500"} style={{ width: left + "%" }} />
              </div>
            </>}
          </td>
        })}
      </tr>
    })}</tbody>
  </table>
}

function UsagePanel({ socket }: Props) {
  const [snapshot, setSnapshot] = useState<SubscriptionUsageSnapshot | null>(null)
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [request, setRequest] = useState(0)
  useEffect(() => {
    if (!socket) return
    let active = true
    setStatus("loading")
    void socket.command<SubscriptionUsageSnapshot>({ type: "settings.readSubscriptionUsage" }).then(
      result => { if (active) { setSnapshot(result); setStatus("ready") } },
      () => { if (active) setStatus("error") },
    )
    return () => { active = false }
  }, [socket, request])
  return <>
    <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
      Quota remaining
      <button type="button" aria-label="Refresh usage" disabled={!socket || status === "loading"}
        className="rounded-md p-1.5 hover:bg-muted" onClick={() => setRequest(n => n + 1)}>
        <RefreshCw className={socket && status === "loading" ? "size-4 animate-spin" : "size-4"} />
      </button>
    </div>
    {!socket ? <p role="status">Disconnected</p>
      : status === "error" ? <p role="alert">Unable to load usage. Try refreshing.</p>
      : snapshot ? <UsageComparison snapshot={snapshot} />
      : <p role="status">Loading usage…</p>}
  </>
}

export function UsagePopover({ socket }: Props) {
  return <Popover>
    <PopoverTrigger asChild>
      <button type="button" aria-label="Usage" title="Usage"
        className="flex size-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted">
        <Gauge className="size-4" />
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="end" collisionPadding={8} aria-label="Usage" className="w-64 p-3 text-sm">
      <UsagePanel socket={socket} />
    </PopoverContent>
  </Popover>
}
