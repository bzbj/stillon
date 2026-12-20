import { useEffect, useState } from "react"
import { Check, Folders, Monitor } from "lucide-react"
import type { ConnectHost, SharedWorkspaceEntry } from "../../shared/connect"
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover"
import { cn } from "../lib/utils"

type Choice = Pick<ConnectHost, "name" | "url" | "online"> & { current: boolean; paused?: boolean; machineName?: string }
type Destinations = { hosts: Choice[] | null; shares: Choice[] | null }
type Props = { guest: boolean; href: string; description: string; dot: string }

export function sharedChoices(entries: SharedWorkspaceEntry[], origin: string): Choice[] {
  return entries.filter(w => w.accepted).map(w => ({
    name: w.workspaceName, machineName: w.machineName,
    url: w.url, online: w.online, current: w.url === origin,
  }))
}

async function readDestinations(signal: AbortSignal): Promise<Destinations> {
  async function get(path: string) {
    const response = await fetch(path, { signal, cache: "no-store", redirect: "error" })
    if (!response.ok) throw new Error("Unable to load destinations")
    return response.json()
  }
  const [hosts, shares] = await Promise.all([
    get("/_connect/hosts").then((data: { hosts: ConnectHost[]; currentHostId: string }) => data.hosts.map(host =>
      ({ ...host, current: host.id === data.currentHostId }))).catch(() => null),
    get("/_connect/shared-workspaces").then(data =>
      sharedChoices(data.sharedWorkspaces, window.location.origin)).catch(() => null),
  ])
  return { hosts, shares }
}

function DestinationsGroup({ title, items, computers = false }: { title: string; computers?: boolean; items: Choice[] | null }) {
  if (!items?.length) return null
  return <section className="border-border [&+section]:mt-1 [&+section]:border-t">
    <h3 className="px-2 py-1.5 text-xs text-muted-foreground">{title}</h3>
    {items.map(item => {
      const status = item.paused ? "Paused" : !item.online ? "Offline" : null
      const row = <>
        {computers && <Monitor aria-hidden="true" className={cn("size-4 shrink-0", !item.current && "text-muted-foreground", status && "opacity-60")} />}
        {item.machineName && (
          <span title={item.machineName} className="w-[84px] max-w-[40%] shrink-0 truncate rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-center text-[11px] leading-4 text-muted-foreground">
            {item.machineName}
          </span>
        )}
        <span className="min-w-0 flex-1 break-words">{item.name}</span>
        {status && <span className={cn("ml-auto shrink-0 text-muted-foreground", computers
          ? "rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-[11px] leading-4"
          : "text-xs")}>{status}</span>}
        {item.current && <Check className="size-4 shrink-0" />}</>
      const style = "flex items-center justify-between gap-2 rounded-lg p-2 text-sm"
      return item.current || status
        ? <div key={item.url} aria-current={item.current || undefined} className={cn(style, status && "text-muted-foreground", item.current && "bg-muted")}>{row}</div>
        : <a key={item.url} className={cn(style, "hover:bg-muted focus-visible:bg-muted")} href={`${item.url}/_connect/login`}>{row}</a>
    })}
  </section>
}

export function SwitcherView({ guest, href, description, dot, data, open, onOpenChange }: Props & {
  data: Destinations | undefined; open: boolean; onOpenChange: (open: boolean) => void
}) {
  const personal = !guest || !!data?.hosts?.length
  const failed = data && (!data.hosts || !data.shares)
  const alternative = data && [...(data.hosts ?? []), ...(data.shares ?? [])].some(item => !item.current)
  if (guest && !failed && !alternative) {
    return <span title={description} className={cn("mx-2 size-2 shrink-0 rounded-full", dot)} />
  }
  const Icon = personal ? Monitor : Folders
  const label = personal ? "Switch computer or workspace" : "Switch workspace"
  return <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>
      <button type="button" aria-label={label} title={`${label} · ${description}`}
        className="relative flex size-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted">
        <Icon className="size-4" />
        <span className={cn("absolute right-1.5 top-1.5 size-2 rounded-full ring-2 ring-background", dot)} />
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="end" aria-label={label} className={cn(
      "max-h-[70dvh] max-w-[calc(100vw-2rem)] overflow-y-auto p-1.5", data?.shares?.length ? "w-72" : "w-60",
    )}>
      {!data ? <p role="status" className="p-2 text-xs">Loading…</p> : <>
        <DestinationsGroup computers title="My computers" items={data.hosts} />
        <DestinationsGroup title="Shared workspaces" items={data.shares} />
        {failed && <p role="alert" className="p-2 text-xs">Some destinations are unavailable.</p>}
        {(failed || !alternative) && <a href={href} className="block p-2 text-xs underline">Open StillOn Connect</a>}
      </>}
    </PopoverContent>
  </Popover>
}

export function ComputerSwitcher(props: Props) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<Destinations>()
  const active = props.guest || open
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let loading = false
    async function refresh() {
      if (loading || document.hidden) return
      loading = true
      const result = await readDestinations(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      loading = false
      if (controller.signal.aborted) return
      setData(result)
      if (props.guest && result.hosts?.length === 0 && result.shares?.every(w => w.current)) setOpen(false)
    }
    void refresh()
    const timer = window.setInterval(refresh, 30000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [active, props.guest])
  return <SwitcherView {...props} data={data} open={open} onOpenChange={value => {
    setOpen(value)
    if (!value && !props.guest) setData(undefined)
  }} />
}
