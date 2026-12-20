import { useEffect, useState } from "react"
import { Button } from "../components/ui/button"

type Location = { profile: string, managed: boolean, canMove: boolean, automatic: boolean }
type Review = { token: string, items: { id: string, date: string, version: string }[] }

async function request<T>(action: string, fields = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/storage", { method: "POST", signal,
    headers: { "Content-Type": "application/json", "X-StillOn-Storage": "1" },
    body: JSON.stringify({ action, ...fields }) })
  if (response.status === 403) throw Error("Open StillOn directly on this computer using 127.0.0.1.")
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}

export function StorageSettings() {
  const [info, setInfo] = useState<Location>()
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState("")
  const [review, setReview] = useState<Review>()
  const [selected, setSelected] = useState<string[]>([])

  async function run(action: string, signal?: AbortSignal) {
    if (action === "remove" && !confirm("Permanently delete the selected backups? These recovery points will be lost.")) return
    if (action === "enable" && !confirm("Keep the two latest verified recovery points and remove older eligible backups created from now on? Existing backups stay unchanged.")) return
    setBusy(true)
    setNotice("")
    setReview(undefined)
    try {
      if (action === "review") {
        const plan = await request<Review>("review")
        setSelected([])
        if (plan.items.length) setReview(plan)
        else setNotice("No verified older backups available to remove.")
        return
      }
      if (action !== "location") {
        await request(action, { token: review?.token, selected })
        if (action === "move") {
          setNotice("Follow the StillOn window on this computer. Refresh after the restart.")
          return
        }
        setNotice("Done. Protected items have been kept.")
      }
      setInfo(await request<Location>("location", {}, signal))
    } catch (error) {
      if (!signal?.aborted) setNotice(error instanceof Error ? error.message : "Unable to check this location.")
    } finally { if (!signal?.aborted) setBusy(false) }
  }
  useEffect(() => {
    const controller = new AbortController()
    void run("location", controller.signal)
    return () => controller.abort()
  }, [])

  return <fieldset disabled={busy} className="min-w-0 space-y-2 border-t border-border py-5 text-sm">
    <div className="font-medium">Data location</div>
    {info && <div className="flex flex-wrap items-center gap-3">
      <span className="select-text break-all text-muted-foreground">{info.profile}</span>
      {info.canMove && <Button variant="outline" onClick={()=>run("move")}>Move chats and settings to D:…</Button>}
    </div>}
    {info?.managed && <details>
      <summary className="cursor-pointer">Manage updates and backups</summary>
      <p className="my-2">Automatic backup removal is {info.automatic ? "on" : "off"}. When enabled, StillOn keeps the two latest verified recovery points from new backups.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={()=>run(info.automatic?"disable":"enable")}>{info.automatic?"Stop automatic removal":"Enable automatic removal…"}</Button>
        <Button variant="outline" onClick={()=>run("review")}>Review older backups</Button>
        <Button variant="outline" onClick={()=>run("packages")}>Clean up obsolete app files</Button>
      </div>
      {review && <div className="mt-2 space-y-2">
        {review.items.map(item=><label key={item.id} className="block">
          <input type="checkbox" checked={selected.includes(item.id)} onChange={e=>setSelected(e.target.checked?[...selected,item.id]:selected.filter(id=>id!==item.id))}/> Before {item.version} · {new Date(item.date).toLocaleString()}
        </label>)}
        <Button variant="destructive" disabled={!selected.length} onClick={()=>run("remove")}>Delete selected backups…</Button>
      </div>}
    </details>}
    <div role="status" className="text-muted-foreground">{busy ? info ? "Working…" : "Checking location…" : notice}</div>
    {!info && !busy && <Button onClick={()=>run("location")}>Retry</Button>}
  </fieldset>
}
