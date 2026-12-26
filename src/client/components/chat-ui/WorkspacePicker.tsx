import { useEffect, useRef, useState } from "react"
import { targetKey, type WorkspaceTarget } from "../../../shared/workspace-target"

type Batch = { targets: WorkspaceTarget[]; recent: string[]; partial: boolean }
export function WorkspacePicker({
  projectId,
  choose,
  close,
}: {
  projectId: string
  choose: (t: WorkspaceTarget) => void
  close: () => void
}) {
  const [local, setLocal] = useState<Batch>()
  const [remote, setRemote] = useState<Batch>()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
    const c = new AbortController()
    async function read(connected: boolean) {
      const set = connected ? setRemote : setLocal
      try {
        const r = await fetch("/api/workspace-targets" + (connected ? "?connected=1" : ""), {
          cache: "no-store",
          signal: c.signal,
        })
        if (!r.ok) throw Error()
        const data = await r.json()
        if (!c.signal.aborted) set(data)
      } catch {
        if (!c.signal.aborted) set({ targets: [], recent: [], partial: true })
      }
    }
    void read(false)
    void read(true)
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node)) close()
    }
    document.addEventListener("pointerdown", outside)
    return () => {
      c.abort()
      document.removeEventListener("pointerdown", outside)
    }
  }, [])
  function ordered(batch?: Batch) {
    if (!batch) return []
    const rank = (t: WorkspaceTarget) => {
      const i = batch.recent.indexOf(targetKey(t))
      return i < 0 ? batch.recent.length : i
    }
    return batch.targets.filter(t => t.hostId || t.workspaceId !== projectId).sort((a, b) => rank(a) - rank(b))
  }
  // A slow Connect response must not move a local choice under the pointer.
  const targets = [...ordered(local), ...ordered(remote)]
  return (
    <div ref={panel} role="dialog" aria-labelledby="workspace-title" tabIndex={-1}
      className="absolute bottom-full left-0 z-50 mb-1 max-h-[55dvh] w-full max-w-[360px] overflow-auto rounded-2xl border bg-popover p-2 text-popover-foreground shadow-xl outline-none md:left-10"
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault()
          close()
          return
        }
        const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"))
        const current = rows.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === "Enter" && current < 0) {
          event.preventDefault()
          rows[0]?.click()
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault()
          rows[Math.max(0, Math.min(rows.length - 1, current + (event.key === "ArrowDown" ? 1 : -1)))]?.focus()
        }
      }}
    >
      <h2 id="workspace-title" className="mx-2.5 mb-[3px] mt-[5px] text-[17px] font-bold leading-6"
        style={{fontFamily:"system-ui, sans-serif"}}>Collaborate with...</h2>
      {targets.map(t => (
        <button key={targetKey(t)} type="button" disabled={t.unavailable}
          onClick={() => choose(t)}
          className="flex min-h-12 w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[15px] font-normal hover:bg-muted focus-visible:bg-muted disabled:opacity-50">
          <span className="min-w-0 [overflow-wrap:anywhere]">{t.name}</span>
          <span className="max-w-[48%] text-right text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
            {[t.machine, t.disambiguator, t.shared && "Visible to members", t.unavailable && "Unavailable"].filter(Boolean).join(" · ")}
          </span>
        </button>
      ))}
      {(!targets.length || local?.partial || remote?.partial) && <p role="status" className="px-2.5 py-1 text-xs text-muted-foreground">
        {!local || !remote ? "Loading…" : local.partial || remote.partial ? "Some workspaces are unavailable" : "No other workspaces"}
      </p>}
    </div>
  )
}
