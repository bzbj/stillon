import { useEffect, useState } from "react"
import { ArrowLeft, Check, Monitor } from "lucide-react"
import type { ConnectHost, ConnectLocalStatus, SharedWorkspaceEntry } from "../../shared/connect"
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover"
import { linkEmail, LOCAL_LINK_CHANGED } from "./linkEmail"
import { Button } from "../components/ui/button"
import { cn } from "../lib/utils"

type Choice = Pick<ConnectHost, "name" | "url" | "online"> & { current: boolean; paused?: boolean; machineName?: string }
type Destinations = { hosts: Choice[] | null; shares: Choice[] | null }
type Props = { guest: boolean; href: string; onLocalSettings?: () => void }

export function sharedChoices(entries: SharedWorkspaceEntry[], origin: string): Choice[] {
  return entries.filter(w => w.accepted).map(w => ({
    name: w.workspaceName, machineName: w.machineName,
    url: w.url, online: w.online, current: w.url === origin,
  }))
}

async function readDestinations(signal: AbortSignal, localHostId?: string): Promise<Destinations> {
  async function get(path: string) {
    const response = await fetch(path, { signal, cache: "no-store", redirect: "error" })
    if (!response.ok) throw new Error("Unable to load destinations")
    return response.json()
  }
  const base = localHostId ? "/api/connect-local" : "/_connect"
  const [hosts, shares] = await Promise.all([
    get(base + "/hosts").then((data: { hosts: ConnectHost[]; currentHostId: string }) => data.hosts.map(host =>
      ({ ...host, current: host.id === (localHostId ?? data.currentHostId) }))).catch(() => null),
    get(base + "/shared-workspaces").then(data =>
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

function RemotePrompt({ status, settings }: { status: ConnectLocalStatus | null | undefined; settings: () => void }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (status === undefined) return <p role="status" className="p-2 text-xs">Loading…</p>
  const pending = Boolean(status?.enrollment)
  const available = status?.configured && status.state !== "revocation-pending"
  async function start() {
    if (!status || !available || pending) return settings()
    setBusy(true)
    try {
      const response = await linkEmail(status.origin)
      if (!response.ok) throw new Error()
      settings()
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <div className="space-y-2 p-2 text-sm">
    <h3 className="font-medium">Access your computer anywhere</h3>
    <p className="leading-5 text-muted-foreground">{pending ? "Finish verifying your email to link this computer." : "Continue your conversations from your phone or another computer."}</p>
    {failed && <p role="alert">Could not start linking. Check Remote access settings.</p>}
    <Button size="sm" disabled={busy} onClick={failed ? settings : start}>
      {busy ? "Linking…" : failed || !available ? "Remote access settings" : pending ? "Continue verification →" : "Link email →"}
    </Button>
  </div>
}

export function SwitcherView({ guest, href, data, open, onOpenChange, onLocalSettings, status }: Props & {
  status?: ConnectLocalStatus | null
  data: Destinations | undefined; open: boolean; onOpenChange: (open: boolean) => void
}) {
  if (guest) return <a href={href + "#shared-workspaces"}
    className="flex items-center gap-1.5 rounded-lg p-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
    <ArrowLeft className="size-4" />Shared with me
  </a>
  const failed = data && (!data.hosts || !data.shares)
  const alternative = data && [...(data.hosts ?? []), ...(data.shares ?? [])].some(item => !item.current)
  const prompt = onLocalSettings && !linkedHost(status)
  const label = prompt ? "Remote access" : "Switch computer or workspace"
  return <Popover open={open} onOpenChange={onOpenChange}>
    <PopoverTrigger asChild>
      <button type="button" aria-label={label} title={label}
        className="flex size-9 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted">
        <Monitor className="size-4" />
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="end" collisionPadding={8} aria-label={label} className={cn(
      "max-h-[70dvh] max-w-[calc(100vw-2rem)] overflow-y-auto p-1.5", prompt || data?.shares?.length ? "w-72" : "w-60",
    )}>
      {prompt ? <RemotePrompt status={status} settings={() => { onOpenChange(false); onLocalSettings() }} /> : !data ? <p role="status" className="p-2 text-xs">Loading…</p> : <>
        <DestinationsGroup computers title="My computers" items={data.hosts} />
        <DestinationsGroup title="Shared workspaces" items={data.shares} />
        {failed && <p role="alert" className="p-2 text-xs">Some destinations are unavailable.</p>}
        {(failed || !alternative) && (onLocalSettings
          ? <button type="button" className="block p-2 text-xs underline" onClick={() => { onOpenChange(false); onLocalSettings() }}>Remote access settings</button>
          : <a href={href} className="block p-2 text-xs underline">Open StillOn Connect</a>)}
      </>}
    </PopoverContent>
  </Popover>
}

function linkedHost(status?: ConnectLocalStatus | null) {
  return status && !["revoked", "revocation-pending"].includes(status.state) ? status.hostId : undefined
}

export function ComputerSwitcher(props: Props) {
  const [open, setOpen] = useState(false)
  const local = !props.guest && !!props.onLocalSettings
  const [status, setStatus] = useState<ConnectLocalStatus | null>()
  const [data, setData] = useState<Destinations>()
  useEffect(() => {
    if (props.guest || (!local && !open)) return
    const controller = new AbortController()
    const { signal } = controller
    let loading = false
    async function refresh() {
      if (loading || document.hidden) return
      loading = true
      try {
        let hostId: string | undefined
        if (local) {
          const response = await fetch("/api/connect-local/status", {
            cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          })
          if (!response.ok) throw new Error()
          const next: ConnectLocalStatus = await response.json()
          if (signal.aborted) return
          setStatus(next)
          hostId = linkedHost(next)
          if (!hostId) {
            setData(undefined)
            return
          }
        }
        if (open) {
          const result = await readDestinations(AbortSignal.any([signal, AbortSignal.timeout(10000)]), hostId)
          if (!signal.aborted) setData(result)
        }
      } catch {
        if (!signal.aborted) {
          setStatus(null)
          setData(undefined)
        }
      } finally { loading = false }
    }
    void refresh()
    const timer = window.setInterval(refresh, 30000)
    if (local) window.addEventListener(LOCAL_LINK_CHANGED, refresh)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener(LOCAL_LINK_CHANGED, refresh)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [local, open, props.guest])
  return <SwitcherView {...props} status={status} data={data} open={open} onOpenChange={value => {
    setOpen(value)
    if (!value) setData(undefined)
  }} />
}
