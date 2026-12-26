import { useRef, useState } from "react"
import { isSharedWorkspaceBrowser, useWorkspaceSharingStore } from "../../stores/workspaceSharingStore"

type Language = "en" | "zh"
type Status = "checking" | "current" | "ready" | "restored" | "disabled" | "owner" | "failed"

// This runs only in the composer submit path. In particular, never interpret
// a transcript, incoming message, tool result or forwarded task as a command.
export function webUICommand(text: string, hasAttachments: boolean, delegated: boolean): Language | undefined {
  if (hasAttachments || delegated) return
  const command = text.trim()
  if (command === "/update-ui") return "en"
  if (/^(?:拉取代码[，, ]?热更新|检查界面更新)[。！!]?$/u.test(command)) return "zh"
}

const copy = {
  zh: {
    action: "检查界面更新", hint: "仅检查 StillOn 界面更新，当前任务继续运行。",
    checking: "正在检查 StillOn 界面更新…", current: "当前界面已是最新。",
    ready: "新版界面已就绪。原窗口会保留任务和草稿。", restored: "已恢复安装包自带的界面。",
    disabled: "这台主机尚未启用界面热更新。", owner: "请在自己的主机窗口检查更新。",
    failed: "检查未完成，当前界面仍可使用。", open: "打开新版", bundled: "打开内置界面",
    retry: "重试", close: "关闭", later: "稍后",
  },
  en: {
    action: "Check for interface updates", hint: "Check only the StillOn interface. Your task will continue.",
    checking: "Checking for interface updates…", current: "Your interface is up to date.",
    ready: "New interface ready. Tasks and drafts stay in this tab.", restored: "The bundled interface is available again.",
    disabled: "Interface updates are not enabled on this host.", owner: "Check for updates from your own host.",
    failed: "Could not check for updates. You can keep using this tab.", open: "Open new version", bundled: "Open bundled interface",
    retry: "Retry", close: "Dismiss", later: "Later",
  },
}

export function loadedWebUI() {
  if (typeof document === "undefined") return
  if (new URLSearchParams(document.location?.search).get("stillon-ui") === "builtin") return "builtin"
  return document.querySelector<HTMLMetaElement>('meta[name="stillon-web-ui"]')?.content
}

async function check(guest: boolean): Promise<Status> {
  if (guest) return "owner"
  const loaded = loadedWebUI()
  if (!loaded) return "disabled"
  const response = await fetch("/api/web-ui/check", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    credentials: "same-origin", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30_000),
  })
  if (response.status === 403) return "owner"
  if (!response.ok) return "failed"
  const result = await response.json()
  if (result.enabled === false) return "disabled"
  if (result.enabled !== true || typeof result.id !== "string" || typeof result.bundled !== "boolean") return "failed"
  if (result.id === loaded || (loaded === "builtin" && result.bundled)) return "current"
  return result.bundled ? "restored" : "ready"
}

export function useWebUIUpdate(command?: Language) {
  const guest = useWorkspaceSharingStore(s => s.view?.mode === "guest") || isSharedWorkspaceBrowser()
  const [notice, setNotice] = useState<{ language: Language; status: Status }>()
  const busy = useRef(false)
  async function submit(language: Language) {
    if (busy.current) return
    busy.current = true
    setNotice({ language, status: "checking" })
    const status = await check(guest).catch(() => "failed" as const)
    busy.current = false
    setNotice({ language, status })
  }
  const language = command ?? notice?.language ?? "en"
  const text = copy[language]
  const status = notice?.status
  const open = status === "ready" || status === "restored"
  const hint = command && status !== "checking"
  const feedback = (hint || status) && (
    <div role="status" className="mx-auto flex max-w-[840px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm text-muted-foreground">
      <span>{hint ? guest ? text.owner : text.hint : text[status!]}</span>
      {!hint && open && (
        <a className="inline-flex min-h-9 items-center font-medium text-foreground underline underline-offset-4" target="_blank" rel="noopener noreferrer"
          href={window.location.origin + window.location.pathname}>{status === "ready" ? text.open : text.bundled}</a>
      )}
      {!hint && status === "failed" && <button type="button" className="min-h-9 text-foreground underline" onClick={() => void submit(language)}>{text.retry}</button>}
      {!hint && status !== "checking" && <button type="button" className="min-h-9 px-1 hover:text-foreground" onClick={() => setNotice(undefined)}>{open ? text.later : text.close}</button>}
    </div>
  )
  return { submit, feedback, action: text.action, checking: status === "checking", guest }
}
