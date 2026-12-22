import { useEffect, useState } from "react"
import type { CodexSourcesStatus } from "../../shared/codex-sources"
import { Button } from "../components/ui/button"

export function CodexSourcePicker({ disabled, onChange }: { disabled: boolean; onChange: () => Promise<void> }) {
  const [data, setData] = useState<CodexSourcesStatus>()
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    fetch("/api/codex-sources", { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw Error()
      setData(await response.json())
    }).catch(() => { if (!controller.signal.aborted) setError("Unable to check sources. Recheck installation to retry.") })
    return () => controller.abort()
  }, [revision])
  async function select(id: string) {
    setSaving(true); setError("")
    try {
      const response = await fetch("/api/codex-sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) })
      if (!response.ok) { setError((await response.json()).error || "Unable to change source."); return }
      await onChange()
    } catch { setError("Check your connection and recheck the selected source.") }
    finally { refresh(n => n + 1); setSaving(false) }
  }
  return <fieldset disabled={disabled || saving || data?.mode === "environment"} className="space-y-2 text-sm">
    <legend className="font-medium">Codex CLI source</legend>
    {data && <>
      {data.mode === "environment" ? <p>Set by CODEX_EXECUTABLE on this computer.</p> :
        <label className="flex items-center gap-2"><input type="radio" checked={data.mode === "auto"} onChange={() => void select(data.automatic)} />Automatic</label>}
      <p className="text-xs text-muted-foreground">Automatic keeps a working CLI. For a new selection it prefers a remotely updatable CLI, then Codex App or ChatGPT, then other installations.</p>
      {data.fallback && <p role="status">The previous CLI was unavailable. StillOn selected another installation.</p>}
      {data.mode === "custom" && <p>Using a locally configured path.</p>}
      {data.mode === "pinned" && !data.candidates.some(c => c.current) && <p role="alert">Selected source unavailable. Choose another source.</p>}
      {data.candidates.map(item => <label key={item.id} className="flex items-start gap-2 rounded-lg border p-3">
        <input className="mt-1" type="radio" checked={data.mode === "pinned" && item.current} onChange={() => void select(item.id)} />
        <span className="min-w-0">{item.label} · {item.version}{item.current && " · In use"}{item.newer && " · Newer version"}
          <span className="block break-all text-xs text-muted-foreground">{item.path}</span>
          <span className="text-xs text-muted-foreground">{item.updatable ? "Update through StillOn" : item.label === "ChatGPT" ? "Updates with ChatGPT" : item.label === "Codex App" ? "Updates with Codex App" : "Update through original installer"}</span>
        </span>
      </label>)}
      {data.mode === "auto" && data.candidates.length > 1 && <Button size="sm" variant="outline" onClick={() => void select(data.automatic)}>Reapply priority</Button>}
    </>}
    {saving && <p role="status">Switching source…</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </fieldset>
}
