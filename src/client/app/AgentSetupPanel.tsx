import { CodexSourcePicker } from "./CodexSourcePicker"
import { isAddonProvider } from "../../shared/types"
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react"
import { CheckCircle2, ChevronDown, ExternalLink, Loader2, Terminal } from "lucide-react"
import type { AgentProvider } from "../../shared/types"
import { PROVIDER_SETUP_GUIDES, type ProviderSetupStatus } from "../../shared/provider-setup"
import { Button } from "../components/ui/button"
import { Input } from "../components/ui/input"
import { cn } from "../lib/utils"
import { useProviderCatalog } from "../hooks/useProviderCatalog"

export function AgentSetupPanel({ initialProvider = "codex", machineName, onStatus, onUse, showProviderPicker = true, hideUseWhenReady = false, collapseWhenReady = false, cliActions, children }: {
  showProviderPicker?: boolean; hideUseWhenReady?: boolean; collapseWhenReady?: boolean; cliActions?: ReactNode; children?: ReactNode
  initialProvider?: AgentProvider; machineName?: string | null
  onStatus: (provider: AgentProvider, ready: boolean, version?: string) => void
  onUse: (provider: AgentProvider) => Promise<void>
}) {
  const [provider, setProvider] = useState<AgentProvider>(initialProvider)
  const providers = useProviderCatalog()
  const [status, setStatus] = useState<ProviderSetupStatus | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  const [waiting, setWaiting] = useState<"login" | "install" | null>(null)
  const [progress, setProgress] = useState("")
  const [confirmInstall, setConfirmInstall] = useState(false)
  const [existing, setExisting] = useState(false), [executable, setExecutable] = useState("")
  const [sourceRevision, setSourceRevision] = useState(0)
  const [complete, setComplete] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const canCollapse = collapseWhenReady && status?.state === "ready" && !error && !waiting
  const request = useRef(0), callbacks = useRef({ onStatus, onUse })
  callbacks.current = { onStatus, onUse }
  const label = provider === "agy" ? "Antigravity CLI" : provider === "gemini" ? "Gemini" : provider === "deepseek" ? "DeepSeek Harness" : provider === "codex" ? "Codex" : "Claude Code"
  const check = useCallback(async () => {
    const id = ++request.current
    setBusy(true); setError("")
    try {
      const response = await fetch(`/api/provider-setup/${provider}/status`, { cache: "no-store" })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || "Unable to check the Agent.")
      if (request.current !== id) return
      setSourceRevision(n => n + 1); setStatus(data); callbacks.current.onStatus(provider, data.state === "ready", data.version)
      setWaiting(null)
    } catch (error) { if (request.current === id) setError(error instanceof Error ? error.message : "Check failed.") }
    finally { if (request.current === id) setBusy(false) }
  }, [provider])
  useEffect(() => { setProgress(""); setStatus(null); setWaiting(null); setComplete(false); setConfirmInstall(false); setExisting(false); setExpanded(false); void check(); return () => { request.current++ } }, [check])
  async function desktopSetup(action: "managed" | "mirror" | "browser") {
    const id = ++request.current
    setBusy(true)
    setError("")
    setProgress(action === "browser" ? "Complete sign-in in your browser…" : "Downloading and verifying Codex…")
    try {
      const response = await fetch(`/api/provider-setup/codex/${action}`, { method: "POST" })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "Codex setup failed.")
      if (request.current !== id) return
      setConfirmInstall(false)
      setProgress("")
      await check()
    } catch (cause) {
      if (request.current === id) setError(cause instanceof Error ? cause.message : "Recheck Codex and try again.")
    } finally {
      if (request.current === id) { setBusy(false); setProgress("") }
    }
  }
  async function openTerminal(action: "login" | "install") {
    setBusy(true); setError("")
    try {
      const response = await fetch(`/api/provider-setup/${provider}/${action}`, { method: "POST" })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || "Unable to open the terminal.")
      setWaiting(action); setConfirmInstall(false)
    } catch (error) { setError(error instanceof Error ? error.message : "Unable to open the terminal.") }
    finally { setBusy(false) }
  }
  async function useExecutable(value: string | null) {
    setBusy(true); setError("")
    try {
      const response = await fetch(`/api/provider-setup/${provider}/executable`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ executable: value }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || "Unable to use this executable.")
      setSourceRevision(n => n + 1); setStatus(data); callbacks.current.onStatus(provider, data.state === "ready", data.version); setWaiting(null); setExisting(false)
    } catch (error) { setError(error instanceof Error ? error.message : "Unable to use this executable.") }
    finally { setBusy(false) }
  }
  async function finish() {
    setBusy(true); setError("")
    try { await callbacks.current.onUse(provider); setComplete(true) }
    catch (error) { setError(error instanceof Error ? error.message : "Unable to save the selected Agent.") }
    finally { setBusy(false) }
  }
  return <div className="space-y-5">
    {showProviderPicker && <div><h3 className="text-sm font-semibold">1. Choose one Agent</h3><p className="mt-1 text-xs text-muted-foreground">You only need one to get started. You can add another later.</p>
      <div className="mt-3 grid grid-cols-2 gap-3">{providers.map(({ id: value }) => <button key={value} type="button" aria-pressed={provider === value} disabled={busy} onClick={() => setProvider(value)} className={cn("rounded-xl border p-3 text-left text-sm transition-colors disabled:opacity-60", provider === value ? "border-primary bg-primary/5 font-semibold" : "border-border hover:bg-muted")}>
        {value === "agy" ? "Antigravity CLI" : value === "gemini" ? "Gemini CLI" : value === "deepseek" ? "DeepSeek Harness" : value === "codex" ? "Codex" : "Claude Code"}{value === "codex" && <span className="mt-1 block text-[10px] font-normal text-muted-foreground">Recommended</span>}
      </button>)}</div>
    </div>}
    {canCollapse && <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
      <p role="status" className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300"><CheckCircle2 aria-hidden="true" className="size-4" />Ready</p>
      <Button variant="ghost" size="sm" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Hide details" : "Configure"}<ChevronDown aria-hidden="true" className={cn("ml-1 size-4 transition-transform", expanded && "rotate-180")} />
      </Button>
    </div>}
    <div id={detailsId} hidden={canCollapse && !expanded} className="space-y-5">
    <div className={cn("space-y-3", !canCollapse && "border-t border-border pt-4")}><h3 className="text-sm font-semibold">{showProviderPicker ? "2. " : ""}Check {label} CLI</h3>
      {provider === "codex" && (status || error) && (!canCollapse || expanded) && <CodexSourcePicker key={sourceRevision} disabled={busy} onChange={check} />}
      {!status ? <p className="flex items-center gap-2 text-sm text-muted-foreground">{busy && <Loader2 className="size-4 animate-spin" />}Checking for an existing installation…</p> : status.installed ? <div className="rounded-lg bg-muted/50 p-3 text-sm"><p className="font-medium">{status.source === "StillOn" ? "Managed by StillOn" : status.source === "Codex App" ? "Using Codex App" : status.source === "ChatGPT" ? "Using ChatGPT" : "Existing CLI found"}{status.version ? ` · ${status.version}` : ""}</p><p className="mt-1 break-all font-mono text-xs text-muted-foreground">{status.executable}</p></div> : <>
        <p className="text-sm text-muted-foreground">Could not find {label} CLI on {machineName || "this computer"}. If you already installed it, recheck or choose its location.</p>
        {status.canOpenTerminal && <Button disabled={busy || Boolean(waiting)} onClick={() => setConfirmInstall(true)}>Install {label} CLI</Button>}
      </>}
      {status?.managedUpdate && status.canOpenTerminal && <Button disabled={busy} onClick={() => setConfirmInstall(true)}>Update to {status.managedUpdate}</Button>}
      {confirmInstall && status?.canOpenTerminal && (!status.installed || status.managedUpdate) && <div className="space-y-3 rounded-lg border border-border p-3">
        {!status.installed && provider === "codex" && <Button disabled={busy} onClick={() => void openTerminal("install")}>Install with the official installer</Button>}
        {provider === "codex" && <details open={status.installed}><summary className="cursor-pointer text-sm">StillOn-managed installation</summary>
          <p className="text-sm">Install a verified copy of Codex in StillOn’s data folder. No Node.js or Codex app required.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void desktopSetup("managed")}>Install from npm</Button>
            <Button variant="outline" disabled={busy} onClick={() => void desktopSetup("mirror")}>Use npmmirror instead</Button>
          </div>
          <p className="text-xs text-muted-foreground">The optional third-party mirror uses the same integrity check.</p>
        </details>}
        {!status.installed && provider !== "codex" && <p className="text-sm">You can also run the official {label} installer in a terminal on {machineName || "this computer"}.</p>}
        <div className="flex flex-wrap gap-2">
          {!status.installed && provider !== "codex" && <Button disabled={busy} variant="outline" onClick={() => void openTerminal("install")}>Open terminal and install</Button>}
          <Button disabled={busy} variant="ghost" onClick={() => setConfirmInstall(false)}>Cancel</Button>
        </div>
      </div>}
      {progress && <p role="status" className="text-sm">{progress}</p>}
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => void check()}>{waiting === "install" ? "I have installed it · Recheck" : "Recheck installation"}</Button>{(status?.canOpenTerminal || (isAddonProvider(provider) && status?.canSelectExecutable)) && <Button variant="ghost" disabled={busy} onClick={() => setExisting(!existing)}>{provider === "codex" ? "Advanced · Custom CLI path" : "Use an existing CLI"}</Button>}{status?.source !== "StillOn" && <div className="contents" key={sourceRevision}>{cliActions}</div>}</div>
      {existing && <div className="space-y-2 rounded-lg border border-border p-3"><label htmlFor={`${detailsId}-executable`} className="text-xs font-medium">Existing CLI executable</label><Input id={`${detailsId}-executable`} value={executable} onChange={event => setExecutable(event.target.value)} placeholder={status?.platform === "win32" ? `C:\\Users\\example\\.local\\bin\\${provider}.exe` : `~/.local/bin/${provider}`} /><div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy || !executable.trim()} onClick={() => void useExecutable(executable)}>Use this CLI</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void useExecutable(null)}>Use automatic detection</Button></div></div>}
      <a href={PROVIDER_SETUP_GUIDES[provider]} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted-foreground underline">Official CLI installation guide<ExternalLink className="size-3" /></a>
    </div>
    <div className="space-y-3 border-t border-border pt-4"><h3 className="text-sm font-semibold">{showProviderPicker ? "3. " : ""}{isAddonProvider(provider) ? "CLI status" : `Sign in to ${label}`}</h3>
      {status?.state === "ready" ? <><p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="size-4" />{isAddonProvider(provider) ? `${label} CLI is available.` : `${label} CLI is signed in.`}</p>{!hideUseWhenReady && <Button disabled={busy || complete} onClick={() => void finish()}>{complete ? "Agent setup complete" : `Use ${label}`}</Button>}{complete && <a className="ml-3 text-sm underline" href="/">Open a workspace</a>}</> : <>
        <p className="text-sm leading-6 text-muted-foreground">{provider === "deepseek" ? "Configure model services in Agent Engines → DeepSeek Harness → Advanced settings, or use your existing Harness configuration." : provider === "codex" ? "Complete sign-in with ChatGPT in your browser. If it does not open, try terminal sign-in." : "Sign in with the official CLI in a visible terminal. Complete its browser sign-in, then return here."}</p>
        {status?.canOpenTerminal ? <div className="flex flex-wrap gap-2">
          {provider === "codex" && status.state === "signed-out" && <Button disabled={busy} onClick={() => void desktopSetup("browser")}>Sign in with ChatGPT</Button>}
          <Button variant="outline" disabled={busy || !status.installed || status.state === "error"} onClick={() => void openTerminal("login")}><Terminal className="mr-2 size-4" />{waiting === "login" ? "Reopen sign-in terminal" : "Open terminal to sign in"}</Button><Button variant="outline" disabled={busy || !status.installed} onClick={() => void check()}>Check sign-in</Button></div> : status && !isAddonProvider(provider) && <p className="text-sm text-muted-foreground">Open StillOn locally on {machineName || "the Agent computer"} to install or sign in.</p>}
      </>}
      {waiting && <p role="status" className="text-xs text-muted-foreground">Finish {waiting === "install" ? "installation" : "sign-in"} in the terminal, then recheck. Closing the terminal keeps this step unfinished.</p>}
      {status?.message && <p className="text-sm text-muted-foreground">{status.message}</p>}
    </div>
    {children}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}
