import { useEffect, useEffectEvent, useRef, useState } from "react"
import { ArrowLeft } from "lucide-react"
import { useWorkspaceSharingStore } from "../stores/workspaceSharingStore"

export function guestSwitcherUrl(href: string, workspace: URL, scope: string | null) {
  const share = /^w-([a-f0-9]{32})\./.exec(workspace.hostname)?.[1]
  if (!share || !scope || !/^https?:\/\//.test(href) || !URL.canParse(href)) return
  const url = new URL("/switcher", href)
  if (url.origin === workspace.origin || url.protocol !== workspace.protocol) return
  url.search = new URLSearchParams({ share, scope }).toString()
  return url
}

// The shared host must never receive the visitor's destination names or links.
// Connect renders them in its own origin and handles all navigation there.
export function GuestDestinations({ href, onClose }: { href: string; onClose: () => void }) {
  const scope = useWorkspaceSharingStore(s => s.scope)
  const url = guestSwitcherUrl(href, new URL(window.location.href), scope)
  const close = useEffectEvent(onClose)
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState<number>()
  const origin = url?.origin
  useEffect(() => {
    if (!origin) return
    function receive(event: MessageEvent) {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return
      if (event.data?.type === "stillon:switcher-close") close()
      if (event.data?.type === "stillon:switcher-size" && Number.isSafeInteger(event.data.height) && event.data.height > 0) {
        setHeight(event.data.height)
      }
    }
    window.addEventListener("message", receive)
    const timer = window.setTimeout(() => setHeight(value => value ?? 0), 5000)
    return () => {
      window.removeEventListener("message", receive)
      window.clearTimeout(timer)
    }
  }, [origin])
  return <>
    {url && height === undefined && <p role="status" className="p-2 text-xs">Loading…</p>}
    {url && <iframe ref={frame} title="Computers and shared workspaces" src={url.href}
      sandbox="allow-scripts allow-same-origin allow-top-navigation-by-user-activation" referrerPolicy="no-referrer"
      className="block max-h-[calc(70dvh-4rem)] w-full border-0" style={{ height: height || 0 }} />}
    <a href={href + "#shared-workspaces"}
      className="flex items-center gap-1.5 rounded-lg p-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
      <ArrowLeft className="size-4" />Shared with me
    </a>
  </>
}
