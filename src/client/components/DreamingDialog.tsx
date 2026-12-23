import { useEffect, useRef, useState } from "react"
import { Moon } from "lucide-react"
import { dreamingSteps, type DreamTarget } from "../../shared/workspace-care"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter, DialogPrimaryButton } from "./ui/dialog"

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const field = "mt-1 block w-full min-w-0 rounded-lg border border-border bg-background p-2 text-sm"

export function DreamingDialog({ projectId, title, onClose, onEnabled }: {
  projectId: string; title: string; onClose: () => void; onEnabled: () => void
}) {
  const url = "/api/projects/" + encodeURIComponent(projectId) + "/schedules?dreaming=1"
  const [targets, setTargets] = useState<DreamTarget[]>()
  const [editing, setEditing] = useState(false)
  const [weekly, setWeekly] = useState(true)
  const [day, setDay] = useState(0)
  const [time, setTime] = useState("02:00")
  const [localZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
  const [zone, setZone] = useState(localZone)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const retry = useRef<{ key: string; id: string } | null>(null)
  const selected = targets?.[0]
  const recommended = weekly && day === 0 && time === "02:00"
  useEffect(() => {
    const controller = new AbortController()
    void fetch(url, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error()
      const rows: DreamTarget[] = await response.json()
      setTargets(rows)
    }).catch(() => { if (!controller.signal.aborted) setError("Could not load conversations. Reopen to retry.") })
    return () => controller.abort()
  }, [url])

  async function enable() {
    if (busy || !selected) return
    try { new Intl.DateTimeFormat("en", { timeZone: zone }) }
    catch { setError("Enter a valid time zone, such as Asia/Singapore."); return }
    const data = { chatId: selected.chatId, provider: selected.provider, model: selected.model,
      permissionMode: selected.permissionMode, day: weekly ? day : null, dailyAt: time, timeZone: zone }
    const key = JSON.stringify(data)
    if (retry.current?.key !== key) retry.current = {key, id: crypto.randomUUID()}
    setBusy(true)
    setError("")
    try {
      const response = await fetch(url, {method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({...data, operationId: retry.current.id}), signal: AbortSignal.timeout(15000)})
      const result = await response.json()
      if (response.ok && result.id) { onEnabled(); return }
      setError(result.error === "DREAMING_EXISTS" ? "Dreaming already exists. Check Automations." :
        "Could not save. Check the schedule or reopen Dreaming to try again.")
    } catch { setError("No confirmation received. Check Automations or retry with the same settings.") }
    finally { setBusy(false) }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent size="sm" className="w-[calc(100%-1.5rem)]">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><Moon className="size-4"/>Dreaming</DialogTitle>
        <p className="text-sm font-medium">{dreamingSteps.join(" · ")}</p>
        <DialogDescription className="break-words">Your agent reviews past work, learns from experience, and keeps {title} organized.</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4 text-sm">
        <div className="rounded-xl bg-muted p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">{weekly ? `Every ${days[day]}` : "Every day"} at {time || "—"}</span>
            <button type="button" disabled={busy || (editing && (!time || !zone.trim()))} aria-expanded={editing}
              className="shrink-0 cursor-pointer text-primary underline underline-offset-4" onClick={() => setEditing(!editing)}>
              {editing ? "Done" : "Change"}
            </button>
          </div>
          <p className="break-words text-xs text-muted-foreground">{zone === localZone ? "Local time" : zone}{recommended && " · Recommended"}</p>
          {editing && <fieldset disabled={busy} className="mt-3 grid min-w-0 grid-cols-2 gap-3 text-sm">
          <label>Frequency<select className={field} value={weekly ? "Weekly" : "Daily"} onChange={e => setWeekly(e.target.value === "Weekly")}>
            <option>Weekly</option><option>Daily</option></select></label>
          {weekly && <label>Day<select className={field} value={day} onChange={e => setDay(+e.target.value)}>
            {days.map((name,i) => <option key={name} value={i}>{name}</option>)}</select></label>}
          <label>Time<input type="time" className={field} value={time} onChange={e => setTime(e.target.value)}/></label>
          <label className={weekly ? "" : "col-span-2"}>Time zone<input className={field} value={zone} onChange={e => setZone(e.target.value)}/></label>
          </fieldset>}
        </div>
        {selected && <p className="text-xs text-muted-foreground">Uses {selected.provider === "codex" ? "Codex" : selected.provider === "claude" ? "Claude" : selected.provider} quota. Stop anytime in Automations.</p>}
        {!targets && !error && <p>Loading…</p>}
        {targets?.length === 0 && <p>Send a regular message in a conversation outside plan mode first.</p>}
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      </DialogBody>
      <DialogFooter>
        <DialogPrimaryButton className="h-12 w-full text-base" disabled={busy || !selected || !time || !zone.trim()} onClick={() => void enable()}>{busy ? "Saving…" : "Enable Dreaming"}</DialogPrimaryButton>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
