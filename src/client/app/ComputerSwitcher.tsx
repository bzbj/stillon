import { useEffect, useState } from "react"
import { Check, Monitor } from "lucide-react"
import type { ConnectHost, SharedWorkspaceEntry } from "../../shared/connect"
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover"
import { cn } from "../lib/utils"

type Choice = Pick<ConnectHost, "name" | "url" | "online"> & { current: boolean; paused?: boolean }

async function choices(shared: boolean, signal: AbortSignal): Promise<Choice[]> {
  const response = await fetch(shared ? "/_connect/shared-workspaces" : "/_connect/hosts", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), cache: "no-store", redirect: "error",
  })
  if (!response.ok) throw new Error("Unable to load computers")
  const data = await response.json()
  if (shared) {
    // Guests must enter through an accepted workspace, never the owner's host.
    return (data.sharedWorkspaces as SharedWorkspaceEntry[]).filter(w => w.accepted).map(w => ({
      name: w.name, url: w.url, online: w.online, current: w.url === window.location.origin,
    }))
  }
  return (data.hosts as ConnectHost[]).map(host => ({ ...host, current: host.id === data.currentHostId }))
}

function ComputerList({ shared }: { shared: boolean }) {
  const [items, setItems] = useState<Choice[] | "error" | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    choices(shared, controller.signal).then(
      rows => { if (!controller.signal.aborted) setItems(rows) },
      () => { if (!controller.signal.aborted) setItems("error") },
    )
    return () => controller.abort()
  }, [shared])
  if (items === "error") return <p role="alert" className="p-2 text-xs">Unable to load computers.</p>
  if (!items) return <p role="status" className="p-2 text-xs">Loading…</p>
  return <>{items.map(item => {
    const status = item.paused ? "Paused" : !item.online ? "Offline" : null
    const row = <><span className="truncate">{item.name}</span>
      {status && <span className="text-xs text-muted-foreground">{status}</span>}
      {item.current && <Check className="size-4 shrink-0" />}</>
    const style = "flex items-center justify-between gap-2 rounded-lg p-2 text-sm"
    return item.current || status
      ? <div key={item.url} aria-current={item.current || undefined} className={cn(style, status && "text-muted-foreground")}>{row}</div>
      : <a key={item.url} className={cn(style, "hover:bg-muted focus-visible:bg-muted")} href={`${item.url}/_connect/login`}>{row}</a>
  })}</>
}

export function ComputerSwitcher({ guest, href, description, dot }: {
  guest: boolean; href: string; description: string; dot: string
}) {
  return <Popover>
    <PopoverTrigger asChild>
      <button type="button" aria-label="Switch computer" title={`Switch computer · ${description}`}
        className="relative flex size-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted">
        <Monitor className="size-4" />
        <span className={cn("absolute right-1.5 top-1.5 size-2 rounded-full ring-2 ring-background", dot)} />
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="end" aria-label="Computers" className="max-h-[70dvh] w-60 overflow-y-auto p-1.5">
      <p className="p-2 text-xs text-muted-foreground">Computers</p>
      <ComputerList shared={false} />
      {guest && <><p className="p-2 text-xs text-muted-foreground">Shared workspaces</p><ComputerList shared /></>}
      <a href={href} className="mt-1 block border-t p-2 text-xs text-muted-foreground hover:text-foreground">All computers</a>
    </PopoverContent>
  </Popover>
}
