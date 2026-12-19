import { useEffect, useState } from "react"
import { Check, Monitor } from "lucide-react"
import type { ConnectHost, SharedWorkspaceEntry } from "../../shared/connect"
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover"
import { cn } from "../lib/utils"

type Choice = Pick<ConnectHost, "name" | "url" | "online"> & { current: boolean; paused?: boolean; hostId?: string; machineName?: string }

async function choices(shared: boolean, signal: AbortSignal): Promise<Choice[]> {
  const response = await fetch(shared ? "/_connect/shared-workspaces" : "/_connect/hosts", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]), cache: "no-store", redirect: "error",
  })
  if (!response.ok) throw new Error("Unable to load computers")
  const data = await response.json()
  if (shared) {
    // Guests must enter through an accepted workspace, never the owner's host.
    return (data.sharedWorkspaces as SharedWorkspaceEntry[]).filter(w => w.accepted).map(w => ({
      hostId: w.hostId || w.id, machineName: w.machineName || w.name, name: w.workspaceName || w.name, url: w.url, online: w.online, current: w.url === window.location.origin,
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
  if (!items.length) return <p className="p-2 text-xs text-muted-foreground">{shared ? "No shared computers" : "No computers linked"}</p>
  if (!shared) return <>{items.map(item => <ComputerRow key={item.url} item={item} />)}</>
  const groups = new Map<string, Choice[]>()
  for (const item of items) {
    const key = item.hostId || item.url
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return <>{Array.from(groups, ([id, group]) => {
    const first = group[0]
    const name = first.machineName || first.name
    if (group.length === 1) return <ComputerRow key={id} item={{ ...first, name }} />
    return <details key={id} open={group.some(item => item.current)}>
      <summary className="cursor-pointer rounded-lg p-2 text-sm hover:bg-muted">{name}</summary>
      <div className="pl-3">{group.map(item => <ComputerRow key={item.url} item={item} />)}</div>
    </details>
  })}</>
}

function ComputerRow({ item }: { item: Choice }) {
  const status = item.paused ? "Paused" : !item.online ? "Offline" : null
  const row = <><span className="truncate">{item.name}</span>
    {status && <span className="text-xs text-muted-foreground">{status}</span>}
    {item.current && <Check className="size-4 shrink-0" />}</>
  const style = "flex items-center justify-between gap-2 rounded-lg p-2 text-sm"
  return item.current || status
    ? <div aria-current={item.current || undefined} className={cn(style, status && "text-muted-foreground")}>{row}</div>
    : <a className={cn(style, "hover:bg-muted focus-visible:bg-muted")} href={`${item.url}/_connect/login`}>{row}</a>
}

export function ComputerSwitcher({ href, description, dot }: {
  href: string; description: string; dot: string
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
      <p className="p-2 text-xs text-muted-foreground">My computers</p>
      <ComputerList shared={false} />
      <p className="p-2 text-xs text-muted-foreground">Shared with me</p>
      <ComputerList shared />
      <a href={href} className="mt-1 block border-t p-2 text-xs text-muted-foreground hover:text-foreground">All computers</a>
    </PopoverContent>
  </Popover>
}
