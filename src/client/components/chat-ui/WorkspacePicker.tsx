import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ChevronRight, Monitor } from "lucide-react"
import { RECENT_WORKSPACE_LIMIT, targetKey, type WorkspaceComputer, type WorkspaceTarget } from "../../../shared/workspace-target"
import { FOCUS_FALLBACK_IGNORE_ATTRIBUTE } from "../../app/chatFocusPolicy"
import { cn } from "../../lib/utils"

type Batch = { targets: WorkspaceTarget[]; partial: boolean }
const local: WorkspaceComputer = { hostId: "", hostName: "This computer", online: true }
const heading = "px-2 py-1.5 text-xs font-normal text-muted-foreground"
const row = "flex w-full items-center gap-2 rounded-lg p-2 text-left text-sm font-normal hover:bg-muted focus-visible:bg-muted disabled:text-muted-foreground"
const wrap = "min-w-0 flex-1 [overflow-wrap:anywhere]"

async function read<T>(query: string, signal: AbortSignal): Promise<T> {
  const response = await fetch("/api/workspace-targets" + query, { cache: "no-store", signal })
  if (!response.ok) throw Error("Catalog unavailable")
  return response.json()
}

export function WorkspacePicker({ projectId, choose, close }: {
  projectId: string
  choose: (t: WorkspaceTarget) => void
  close: () => void
}) {
  const [computers, setComputers] = useState<WorkspaceComputer[] | null>()
  const [selected, setSelected] = useState<WorkspaceComputer>()
  const [history, setHistory] = useState<WorkspaceTarget[]>([])
  const [batch, setBatch] = useState<Batch>()
  const panel = useRef<HTMLDivElement>(null)
  const machines = useRef<HTMLElement>(null)
  const workspaces = useRef<HTMLElement>(null)
  const enterMenu = useRef(false)

  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
    const controller = new AbortController()
    const { signal } = controller
    void read<{ computers: WorkspaceComputer[] }>("?computers=1", signal).then(
      data => { if (!signal.aborted) setComputers(data.computers) },
      () => { if (!signal.aborted) setComputers(null) },
    )
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) close()
    }
    document.addEventListener("pointerdown", outside)
    return () => {
      controller.abort()
      document.removeEventListener("pointerdown", outside)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setHistory([])
    void read<{ targets: WorkspaceTarget[] }>("?recent=" + encodeURIComponent(projectId), signal).then(
      data => { if (!signal.aborted) setHistory(data.targets) },
      () => {}, // Shortcuts are optional. The computer list still works without history.
    )
    return () => controller.abort()
  }, [projectId])

  function open(machine: WorkspaceComputer, keyboard: boolean) {
    if (machine === selected) {
      if (keyboard) workspaces.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus()
      return
    }
    enterMenu.current = keyboard
    setBatch(undefined)
    setSelected(machine)
  }

  // On narrow screens opening the second column can wrap earlier rows.
  useLayoutEffect(() => {
    const menu = machines.current
    const active = menu?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')
    if (active && menu) {
      const bounds = menu.getBoundingClientRect()
      const item = active.getBoundingClientRect()
      if (item.bottom > bounds.bottom) menu.scrollTop += item.bottom - bounds.bottom
      if (item.top < bounds.top) menu.scrollTop -= bounds.top - item.top
    }
  }, [selected])

  useEffect(() => {
    if (!selected) return
    const controller = new AbortController()
    const { signal } = controller
    const query = selected.hostId ? "?hostId=" + encodeURIComponent(selected.hostId) : ""
    void read<Batch>(query, signal).then(
      data => { if (!signal.aborted) setBatch(data) },
      () => { if (!signal.aborted) setBatch({ targets: [], partial: true }) },
    )
    return () => controller.abort()
  }, [selected])

  useEffect(() => {
    if (batch && enterMenu.current) {
      enterMenu.current = false
      workspaces.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus()
    }
  }, [batch])

  const available = [local, ...(computers ?? [])]
  const shortcuts = history.flatMap(t => {
    if (!t.hostId) return t.workspaceId === projectId ? [] : [t]
    const machine = computers?.find(m => m.hostId === t.hostId && !!m.shared === !!t.shared)
    return machine?.online ? [{ ...t, machine: machine.hostName }] : []
  }).slice(0, RECENT_WORKSPACE_LIMIT)
  const targets = batch?.targets.filter(t => t.hostId || t.workspaceId !== projectId) ?? []

  function computer(machine: WorkspaceComputer) {
    const active = machine === selected
    const duplicate = available.some(other => other !== machine && other.hostName === machine.hostName)
    return (
      <button key={machine.hostId} type="button" disabled={!machine.online} aria-expanded={active}
        className={cn(row, active && "bg-muted", selected && "max-[380px]:gap-1.5 max-[380px]:px-1.5")}
        onClick={event => open(machine, event.detail === 0)}
        onKeyDown={event => {
          if (event.key === "ArrowRight") {
            event.preventDefault()
            open(machine, true)
          }
        }}>
        <Monitor aria-hidden className={cn("size-4 shrink-0", !active && "text-muted-foreground")} />
        <span className={wrap}>{machine.hostName}
          {duplicate && machine.hostId && <span className="ml-1 text-xs text-muted-foreground">{machine.hostId.slice(-6)}</span>}
        </span>
        {machine.online ? <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", selected && "max-[380px]:hidden")} />
          : <span className="text-xs">Offline</span>}
      </button>
    )
  }

  return (
    <div ref={panel} role="dialog" aria-labelledby="workspace-title" tabIndex={-1}
      data-state="open" {...{ [FOCUS_FALLBACK_IGNORE_ATTRIBUTE]: "" }}
      className={cn("absolute bottom-full left-0 z-50 mb-1 flex max-h-[55dvh] w-full overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg outline-none md:left-10 md:w-[calc(100%-2.5rem)]",
        selected ? "max-w-[472px]" : shortcuts.length ? "max-w-[272px]" : "max-w-[224px]")}
      onKeyDown={event => {
        const inChildren = workspaces.current?.contains(event.target as Node)
        if (event.key === "Escape" || (selected && event.key === "ArrowLeft")) {
          event.preventDefault()
          event.stopPropagation()
          if (!selected) return close()
          machines.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus()
          setSelected(undefined)
          return
        }
        const column = inChildren ? workspaces.current : machines.current
        const rows = Array.from(column?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])
        const current = rows.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === "Enter" && current < 0) {
          event.preventDefault()
          rows[0]?.click()
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault()
          enterMenu.current = false
          rows[Math.max(0, Math.min(rows.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)))]?.focus()
        }
      }}>
      <section ref={machines} aria-label="Computers" className={cn("min-w-0 overflow-y-auto overscroll-contain p-1.5", selected ? "w-[46%] max-[380px]:w-1/2" : "w-full")}>
        <h2 id="workspace-title" className={heading}>Collaborate with...</h2>
        {available.filter(m => !m.shared).map(computer)}
        {computers?.some(m => m.shared) && <>
          <h3 className={cn(heading, "mt-1 border-t")}>Shared with me</h3>
          {computers.filter(m => m.shared).map(computer)}
        </>}
        {!computers && <p role="status" className={heading}>{computers === null ? "Remote computers unavailable" : "Loading…"}</p>}
        {!selected && shortcuts.length > 0 && <>
          <h3 className={cn(heading, "mt-1 border-t")}>Recent workspaces</h3>
          {shortcuts.map(t => (
            <button key={targetKey(t)} type="button" className={row} onClick={() => choose(t)}>
              <span className={wrap}>{t.name}
                {t.disambiguator && <span className="block text-xs text-muted-foreground">{t.workspaceId}</span>}
                {t.shared && <span className="block text-xs text-muted-foreground">Visible to members</span>}
              </span>
              <span className="max-w-[45%] text-right text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {t.machine}
                {t.hostId && available.filter(m => m.hostName === t.machine).length > 1 && " " + t.hostId.slice(-6)}
              </span>
            </button>
          ))}
        </>}
      </section>
      {selected && <section key={selected.hostId} ref={workspaces} aria-label={"Workspaces on " + selected.hostName}
        className="min-w-0 flex-1 overflow-y-auto overscroll-contain border-l p-1.5">
        <h3 className={heading}>Workspaces</h3>
        {targets.map(t => (
          <button key={targetKey(t)} type="button" disabled={t.unavailable} onClick={() => choose(t)} className={row}>
            <span className={wrap}>{t.name}
              {t.disambiguator && <span className="block text-xs text-muted-foreground">{t.workspaceId}</span>}
              {(t.shared || t.unavailable) && <span className="block text-xs text-muted-foreground">
                {t.unavailable ? "Unavailable" : "Visible to members"}
              </span>}
            </span>
          </button>
        ))}
        {(!targets.length || batch?.partial) && <p role="status" className={heading}>
          {!batch ? "Loading…" : batch.partial ? "Workspaces unavailable" : "No other workspaces"}
        </p>}
      </section>}
    </div>
  )
}
