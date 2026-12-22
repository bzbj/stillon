import { useEffect, useRef, useState } from "react"
import { Moon } from "lucide-react"
import { dreamTask, type DreamTarget } from "../../shared/workspace-care"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogBody, DialogFooter, DialogGhostButton, DialogPrimaryButton } from "./ui/dialog"

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const field = "mt-1 block w-full min-w-0 rounded-lg border border-border bg-background p-2 text-sm"

export function DreamingDialog({ projectId, title, onClose, onEnabled }: {
  projectId: string; title: string; onClose: () => void; onEnabled: () => void
}) {
  const url = "/api/projects/" + encodeURIComponent(projectId) + "/schedules?dreaming=1"
  const [targets, setTargets] = useState<DreamTarget[]>()
  const [chat, setChat] = useState("")
  const [weekly, setWeekly] = useState(true)
  const [day, setDay] = useState(0)
  const [time, setTime] = useState("02:00")
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const retry = useRef<{ key: string; id: string } | null>(null)
  const selected = targets?.find(t => t.chatId === chat)
  const providers = [...new Set(targets?.map(t => t.provider))]
  useEffect(() => {
    const controller = new AbortController()
    void fetch(url, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error()
      const rows: DreamTarget[] = await response.json()
      setTargets(rows)
      setChat(rows[0]?.chatId ?? "")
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
        "Could not save. Check the time, workspace and conversation settings, then reopen.")
    } catch { setError("No confirmation received. Check Automations or retry with the same settings.") }
    finally { setBusy(false) }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent size="sm" className="w-[calc(100%-1.5rem)]">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><Moon className="size-4"/>Set Up Dreaming</DialogTitle>
        <DialogDescription className="break-words">Review recent work in {title} and update agent notes with sources.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <fieldset disabled={busy} className="grid min-w-0 grid-cols-2 gap-3 text-sm">
          <label>Frequency<select className={field} value={weekly ? "Weekly" : "Daily"} onChange={e => setWeekly(e.target.value === "Weekly")}>
            <option>Weekly</option><option>Daily</option></select></label>
          {weekly && <label>Day<select className={field} value={day} onChange={e => setDay(+e.target.value)}>
            {days.map((name,i) => <option key={name} value={i}>{name}</option>)}</select></label>}
          <label>Time<input type="time" className={field} value={time} onChange={e => setTime(e.target.value)}/></label>
          <label className={weekly ? "" : "col-span-2"}>Time zone<input className={field} value={zone} onChange={e => setZone(e.target.value)}/></label>
          {selected && <>
            <label className="col-span-2">Agent<select className={field} value={selected.provider} onChange={e => setChat(targets!.find(t => t.provider === e.target.value)!.chatId)}>
              {providers.map(p => <option key={p} value={p}>{p === "codex" ? "Codex" : p === "claude" ? "Claude" : p}</option>)}</select></label>
            <label className="col-span-2">Run in conversation<select className={field} value={chat} onChange={e => setChat(e.target.value)}>
              {targets!.filter(t => t.provider === selected.provider).map(t => <option key={t.chatId} value={t.chatId}>{t.title}</option>)}</select></label>
            <p className="col-span-2 text-xs text-muted-foreground">{selected.model} · {selected.permissionMode} · Uses this conversation’s context and permissions. Each run uses model quota.</p>
          </>}
        </fieldset>
        {!targets && !error && <p>Loading conversations…</p>}
        {targets?.length === 0 && <p>Send a regular message in a conversation outside plan mode first.</p>}
        <details className="mt-3 text-xs text-muted-foreground"><summary className="cursor-pointer">Review task instructions</summary><p className="mt-2">{dreamTask}</p></details>
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      </DialogBody>
      <DialogFooter><DialogGhostButton disabled={busy} onClick={onClose}>Cancel</DialogGhostButton>
        <DialogPrimaryButton disabled={busy || !selected || !time || !zone.trim()} onClick={() => void enable()}>{busy ? "Saving…" : "Enable Dreaming"}</DialogPrimaryButton>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
