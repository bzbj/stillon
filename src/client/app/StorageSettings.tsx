import { useEffect, useState } from "react"
import { Button } from "../components/ui/button"

interface Summary {
  user: number
  backups: number
  packages: number
  profile: string
  managed: boolean
  canMove: boolean
  automatic: boolean
  partial: boolean
}
type Snapshot = { id: string, date: string, bytes: number, version: string }
type Reply = Summary & { token: string, items: Snapshot[], bytes: number, count: number, skipped: number }

function size(bytes: number) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + " GiB"
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + " MiB"
  return Math.ceil(bytes / 1024) + " KiB"
}

async function request(action: string, fields = {}, signal?: AbortSignal): Promise<Reply> {
  const response = await fetch("/api/storage", { method: "POST", signal,
    headers: { "Content-Type": "application/json", "X-StillOn-Storage": "1" },
    body: JSON.stringify({ action, ...fields }) })
  if (response.status === 403) throw Error("Open StillOn directly in a browser on this computer using 127.0.0.1.")
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}

export function StorageSettings() {
  const [stats, setStats] = useState<Summary>()
  const [days, setDays] = useState(30)
  const [adjust, setAdjust] = useState(false)
  const [checkedPackages, setCheckedPackages] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const [review, setReview] = useState<Reply>()
  const [selected, setSelected] = useState<string[]>([])
  async function run(action: string, signal?: AbortSignal) {
    setBusy(true)
    setNotice("")
    setReview(undefined)
    try {
      if (action === "move") {
        await request("move")
        setNotice("Follow the StillOn window on this computer. Refresh after the restart.")
        return
      }
      if (action === "estimate") {
        const estimate = await request(action, {days})
        if (!estimate.bytes) { setNotice("No eligible chats in this range. Skipped: " + estimate.skipped); return }
        if (!confirm(`Save about ${size(estimate.bytes)} across ${estimate.count} chats? All messages will remain available.`)) return
        const done = await request("save", { days, token: estimate.token })
        setNotice(`Reduced chat files by ${size(done.bytes)}. Skipped: ${done.skipped}.`)
      } else if (action === "review") {
        const plan = await request(action)
        setSelected([])
        if (plan.items.length) setReview(plan)
        else setNotice("No verified older backups available to remove.")
        return
      } else if (action !== "scan") {
        if (action === "enable" && !confirm("Keep the two latest verified recovery points and automatically delete older eligible backups created from now on? Existing backups are excluded.")) return
        if (action === "remove" && !confirm("Permanently delete the selected backups? These recovery points will be lost.")) return
        await request(action, { token: review?.token, selected })
        if (action === "packages") setCheckedPackages(true)
        if (action === "remove") setCheckedPackages(false)
        setNotice("Storage checked. Protected items have been kept.")
      }
      setStats(await request("scan", {}, signal))
    } catch (error) {
      if (!signal?.aborted) setNotice(error instanceof Error ? error.message : "Unable to check storage.")
    } finally { if (!signal?.aborted) setBusy(false) }
  }
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => void run("scan", controller.signal), 50)
    return () => { clearTimeout(timer); controller.abort() }
  }, [])
  const total = stats ? stats.user + stats.packages + stats.backups : 0
  return <fieldset disabled={busy} className="min-w-0 space-y-5 py-4 text-sm">
    <div role="status" className="text-muted-foreground">{busy ? "Checking storage…" : notice}</div>
    {!stats && !busy && <Button onClick={() => run("scan")}>Retry</Button>}
    {stats && <>
      <div className="space-y-3 rounded-xl border p-5">
        <div><strong className="text-2xl">{size(total)}</strong> on this computer</div>
        <div className="flex h-3 overflow-hidden rounded-full" aria-hidden>
          {[stats.packages,stats.user,stats.backups].map((value,i) => <span key={i} style={{flex:value, background:["#7754da","#23ad96","#669aee"][i]}} />)}
        </div>
        <div className="flex flex-wrap justify-between gap-2">
          <span>App &amp; Updates · {size(stats.packages)}</span>
          <span>User Data · {size(stats.user)}</span>
          <span>Backups · {size(stats.backups)}</span>
        </div>
        {(!stats.managed || stats.partial) && <p>Partial estimate. Some locations could not be verified.</p>}
      </div>
      {stats.managed && stats.backups > 0 && !checkedPackages && <Button variant="outline" onClick={()=>run("packages")}>Clean up obsolete app files</Button>}
      <section className="space-y-3 border-t pt-5">
        <h3 className="font-semibold">User Data · {size(stats.user)}</h3>
        <p className="break-all text-muted-foreground">{stats.profile}</p>
        {stats.canMove && <div><p>Move chats and settings to D:. Your app, updates and workspace files stay where they are.</p>
          <Button variant="outline" onClick={()=>run("move")}>Move data…</Button></div>}
        <p>Keep every message. Open and continue chats as usual.</p>
        <div className="flex flex-wrap items-center gap-3">
          {adjust ? <label>Inactive for at least <select className="rounded-md border bg-background p-1" value={days} onChange={event=>setDays(Number(event.target.value))}>
            {[7,30,90].map(d=><option key={d} value={d}>{d} days</option>)}
          </select></label> : <span>Inactive for {days} days or more</span>}
          <button type="button" className="text-primary underline" aria-expanded={adjust} onClick={()=>setAdjust(!adjust)}>{adjust ? "Done" : "Adjust"}</button>
          <Button onClick={()=>run("estimate")}>Save space…</Button>
        </div>
      </section>
      {stats.managed && <section className="space-y-3 border-t pt-5">
        <h3 className="font-semibold">Backups · {size(stats.backups)}</h3>
        <p>Keep two verified recovery points. Automatic removal only applies to future backups while enabled.</p>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={()=>run(stats.automatic?"disable":"enable")}>{stats.automatic?"Stop automatic removal":"Enable automatic removal…"}</Button>
          {!!stats.backups && <Button variant="outline" onClick={()=>run("review")}>Review older backups</Button>}
        </div>
        {review && <div className="space-y-2">
          {review.items.map(item=><label key={item.id} className="block">
            <input type="checkbox" checked={selected.includes(item.id)} onChange={e=>setSelected(e.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id))}/> Before {item.version} · {new Date(item.date).toLocaleString()} · {size(item.bytes)}
          </label>)}
          <Button variant="destructive" disabled={!selected.length} onClick={()=>run("remove")}>Delete selected backups…</Button>
        </div>}
      </section>}
    </>}
  </fieldset>
}
