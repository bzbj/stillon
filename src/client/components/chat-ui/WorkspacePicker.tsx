import { useEffect, useRef, useState } from "react"
import { ArrowLeft, ChevronRight, Monitor, Search } from "lucide-react"
import { matchesTarget, targetKey, type WorkspaceTarget } from "../../../shared/workspace-target"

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
  const [query, setQuery] = useState("")
  const [group, setGroup] = useState("")
  const [local, setLocal] = useState<Batch>()
  const [remote, setRemote] = useState<Batch>()
  const [index, setIndex] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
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
  const targets = [...(local?.targets ?? []), ...(remote?.targets ?? [])].filter(
    (t) => t.hostId || t.workspaceId !== projectId,
  )
  const category = (t: WorkspaceTarget) => (t.shared ? "shared" : (t.hostId ?? "local"))
  const actions: {
    id: string
    heading?: string
    name: string
    detail?: string
    target?: WorkspaceTarget
    open: () => void
  }[] = []
  function entry(t: WorkspaceTarget, heading?: string) {
    const duplicate = targets.some((v) => v !== t && v.name === t.name && v.machine === t.machine)
    actions.push({
      id: targetKey(t),
      heading,
      name: t.name,
      target: t,
      detail: [
        t.machine,
        duplicate ? targetKey(t) : "",
        t.description,
        t.shared ? (t.unavailable ? "Shared · view only" : "Shared · new text task") : t.unavailable ? "Unavailable" : "",
      ]
        .filter(Boolean)
        .join(" · "),
      open: () => choose(t),
    })
  }
  if (query || group) {
    for (const shared of [false, true]) {
      const found = targets.filter(
        (t) => Boolean(t.shared) === shared && (!group || category(t) === group) && matchesTarget(t, query),
      )
      found.forEach((t, i) => entry(t, i ? undefined : shared ? "Shared with me" : "My workspaces"))
    }
  } else {
    const recent = [...(local?.recent ?? []), ...(remote?.recent ?? [])]
      .map((k) => targets.find((t) => targetKey(t) === k && !t.unavailable))
      .filter((t): t is WorkspaceTarget => !!t)
      .slice(0, 3)
    recent?.forEach((t, i) => entry(t, i ? undefined : "Recent"))
    const groups = new Map(targets.map((t) => [category(t), t.shared ? "Shared with me" : t.machine]))
    let first = true
    for (const [key, name] of groups) {
      actions.push({
        id: key,
        name,
        heading: first ? "Browse" : undefined,
        detail: String(targets.filter((t) => category(t) === key).length),
        open: () => {
          setGroup(key)
          setIndex(0)
          panel.current?.querySelector("input")?.focus()
        },
      })
      first = false
    }
  }
  const active = Math.min(index, actions.length - 1)
  useEffect(() => {
    panel.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" })
  }, [active, query, group])
  return (
    <div
      ref={panel}
      className="absolute bottom-full left-0 z-50 mb-1 w-full max-w-[360px] rounded-2xl border bg-popover p-2 text-sm text-popover-foreground shadow-xl"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === "Escape") {
          e.preventDefault()
          e.stopPropagation()
          if (group) {
            setGroup("")
            setIndex(0)
          } else close()
        }
        if (e.target instanceof HTMLInputElement) {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault()
            setIndex(Math.max(0, Math.min(actions.length - 1, active + (e.key === "ArrowDown" ? 1 : -1))))
          }
          if (e.key === "Enter") {
            e.preventDefault()
            const row = actions[active]
            if (row && !row.target?.unavailable) row.open()
          }
        }
      }}
    >
      <div className="flex items-center gap-2 border-b px-2 pb-1">
        {group ? (
          <button
            type="button"
            aria-label="Back"
            onClick={() => {
              setGroup("")
              setIndex(0)
            }}
          >
            <ArrowLeft size={16} />
          </button>
        ) : (
          <Search size={16} />
        )}
        <input
          autoFocus
          aria-label="Find workspace"
          placeholder="Search computers or workspaces"
          className="min-w-0 flex-1 bg-transparent py-2 outline-none"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIndex(0)
          }}
        />
        <button type="button" aria-label="Close" onClick={close}>
          ×
        </button>
      </div>
      <div className="max-h-[min(42dvh,370px)] overflow-auto">
        {actions.map((r, i) => (
          <div key={r.id}>
            {r.heading && <div className="px-2 pt-2 text-xs text-muted-foreground">{r.heading}</div>}
            <button
              type="button"
              aria-current={i === active}
              disabled={r.target?.unavailable}
              className="flex w-full items-center gap-2 rounded-lg p-2 text-left hover:bg-muted aria-current:bg-muted disabled:opacity-60"
              onClick={r.open}
            >
              {!r.target && <Monitor size={15} />}
              <span className="min-w-0 flex-1 break-words">
                {r.name}
                {r.target && <small className="block break-all text-muted-foreground">{r.detail}</small>}
              </span>
              {!r.target && (
                <>
                  {r.detail}
                  <ChevronRight size={14} />
                </>
              )}
            </button>
          </div>
        ))}
        <div className="px-2 text-xs text-muted-foreground">
          {!local || !remote
            ? "Loading…"
            : local.partial || remote.partial
              ? "Some destinations are unavailable"
              : !actions.length
                ? "No matching workspaces"
                : ""}
        </div>
      </div>
    </div>
  )
}
