import { Check, Monitor } from "lucide-react"
import type { ConnectHost } from "../../shared/connect"
import { cn } from "../lib/utils"

type Choice = Pick<ConnectHost, "name" | "url" | "online"> & { current: boolean; paused?: boolean; machineName?: string }
export type Destinations = { hosts: Choice[] | null; shares: Choice[] | null }

export function DestinationList({ hosts, shares, target }: Destinations & { target?: "_top" }) {
  return <>
    <DestinationsGroup computers title="My computers" items={hosts} target={target} />
    <DestinationsGroup title="Shared workspaces" items={shares} target={target} />
  </>
}

function DestinationsGroup({ title, items, computers = false, target }: { target?: "_top"; title: string; computers?: boolean; items: Choice[] | null }) {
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
        : <a key={item.url} target={target} className={cn(style, "hover:bg-muted focus-visible:bg-muted")} href={`${item.url}/_connect/login`}>{row}</a>
    })}
  </section>
}
