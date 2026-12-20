import { useEffect, useRef, useState } from "react"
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
  incomplete?: ("user" | "packages" | "backups")[]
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
  const [estimate, setEstimate] = useState<Reply>()
  const analysis = useRef<AbortController | null>(null)
  const [checkedPackages, setCheckedPackages] = useState(false)
  const [pending, setPending] = useState("")
  const busy = !!pending
  const [notice, setNotice] = useState("")
  const [review, setReview] = useState<Reply>()
  const [selected, setSelected] = useState<string[]>([])
  async function run(action: string, signal?: AbortSignal) {
    setPending(action)
    setEstimate(undefined)
    setNotice("")
    setReview(undefined)
    try {
      if (action === "move") {
        await request("move")
        setNotice("Follow the StillOn window on this computer. Refresh after the restart.")
        return
      }
      if (action === "estimate") {
        analysis.current = new AbortController()
        signal = analysis.current.signal
        const plan = await request(action, {days}, signal)
        if (signal.aborted) return
        if (plan.bytes) setEstimate(plan)
        else setNotice("No eligible chats in this range. Skipped: " + plan.skipped)
        return
      } else if (action === "save" && estimate) {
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
    } finally { if (!signal?.aborted) setPending("") }
  }
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => void run("scan", controller.signal), 50)
    return () => { clearTimeout(timer); controller.abort(); analysis.current?.abort() }
  }, [])
  const partial = stats && (!stats.managed || stats.partial)
  function capacity(group: "user" | "packages" | "backups") {
    if (!stats || (group !== "user" && !stats.managed)) return "Unavailable"
    if (stats.incomplete?.includes(group)) return stats[group] ? size(stats[group]) + " (partial)" : "Unable to verify"
    return size(stats[group])
  }
  const total = stats ? stats.user + stats.packages + stats.backups : 0
  return <fieldset disabled={busy} className="min-w-0 space-y-5 py-4 text-sm">
    <div role="status" className="text-muted-foreground">{pending === "estimate" ? "Analyzing chats…" : pending === "save" ? "Saving space…" : busy ? "Checking storage…" : notice}</div>
    {!stats && !busy && <Button onClick={() => run("scan")}>Retry</Button>}
    {stats && <>
      <div className="space-y-3 rounded-xl border p-5">
        <div><strong className="text-2xl">{partial && !total ? "Unavailable" : size(total)}</strong> {partial ? "verified so far" : "on this computer"}</div>
        {!partial && total > 0 && <div className="flex h-3 overflow-hidden rounded-full" aria-hidden>
          {[stats.packages,stats.user,stats.backups].map((value,i) => <span key={i} style={{flex:value, background:["#7754da","#23ad96","#669aee"][i]}} />)}
        </div>}
        <div className="flex flex-wrap justify-between gap-2">
          <span>App &amp; Updates · {capacity("packages")}</span>
          <span>User Data · {capacity("user")}</span>
          <span>Backups · {capacity("backups")}</span>
        </div>
        {partial && <div className="space-y-2">
          <p>{stats.managed ? "Some locations could not be fully scanned." : "Only user data could be checked. The managed installation could not be verified."}</p>
          <Button variant="outline" onClick={()=>run("scan")}>Retry</Button>
        </div>}
      </div>
      {stats.managed && !checkedPackages && <Button variant="outline" onClick={()=>run("packages")}>Clean up obsolete app files</Button>}
      <section className="space-y-3 border-t pt-5">
        <h3 className="font-semibold">User Data · {capacity("user")}</h3>
        <p className="break-all text-muted-foreground">{stats.profile}</p>
        {stats.canMove && <div><p>Move chats and settings to D:. Your app, updates and workspace files stay where they are.</p>
          <Button variant="outline" onClick={()=>run("move")}>Move data…</Button></div>}
        <p>Keep every message. Open and continue chats as usual.</p>
        <div className="flex flex-wrap items-center gap-3">
          <label>Inactive for <select aria-label="Inactivity period" disabled={busy}
            className="cursor-pointer rounded bg-background font-medium text-primary"
            value={days} onChange={event=>{setDays(Number(event.target.value)); setEstimate(undefined); setNotice("")}}>
            {[7,30,90].map(d=><option key={d} value={d}>{d} days</option>)}
          </select> or more</label>
          {!estimate && <Button className="h-auto whitespace-normal" onClick={()=>run("estimate")}>
            {pending === "estimate" ? "Analyzing… Please stay on this page." : pending === "save" ? "Saving space…" : "Save space…"}
          </Button>}
        </div>
        {estimate && <div className="space-y-2 rounded-lg border p-3">
          <p role="status">Save about {size(estimate.bytes)} across {estimate.count} chats? All messages will remain available.</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={()=>setEstimate(undefined)}>Cancel</Button>
            <Button onClick={()=>run("save")}>Save space</Button>
          </div>
        </div>}
      </section>
      {stats.managed && <section className="space-y-3 border-t pt-5">
        <h3 className="font-semibold">Backups · {capacity("backups")}</h3>
        <p>Automatic removal is {stats.automatic ? "on" : "off"}. When enabled, it keeps the two latest verified recovery points from new backups. Existing backups stay unchanged.</p>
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
