import { useEffect, useState } from "react"
import { Button } from "../components/ui/button"

type Location = { profile: string, canMove: boolean }

async function request<T>(action: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/storage", { method: "POST", signal,
    headers: { "Content-Type": "application/json", "X-StillOn-Storage": "1" },
    body: JSON.stringify({ action }) })
  if (response.status === 403) throw Error("Open StillOn directly on this computer using 127.0.0.1.")
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}

export function StorageSettings() {
  const [info, setInfo] = useState<Location>()
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState("")
  async function run(action: "location" | "move", signal?: AbortSignal) {
    setBusy(true)
    setNotice("")
    try {
      if (action === "move") {
        await request(action)
        setNotice("Follow the StillOn window on this computer. Refresh after the restart.")
      } else {
        setInfo(await request<Location>("location", signal))
      }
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
    <div role="status" className="text-muted-foreground">{busy ? info ? "Working…" : "Checking location…" : notice}</div>
    {!info && !busy && <Button onClick={()=>run("location")}>Retry</Button>}
  </fieldset>
}
