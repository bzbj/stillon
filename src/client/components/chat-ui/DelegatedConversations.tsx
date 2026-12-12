import { useEffect, useState } from "react"
import { ExternalLink, Network } from "lucide-react"
import { Button } from "../ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"

type Link = { url: string; label: string; turns: number }

export function DelegatedConversations({ chatId, running }: { chatId: string; running: boolean }) {
  const [links, setLinks] = useState<Link[]>([])
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    async function refresh() {
      try {
        const response = await fetch("/api/chats/" + encodeURIComponent(chatId) + "/delegations", {
          signal: controller.signal, cache: "no-store",
        })
        if (!response.ok) return
        const data: Link[] = await response.json()
        if (!controller.signal.aborted) setLinks(data.filter(link => {
          const url = new URL(link.url, window.location.origin)
          return ["http:", "https:"].includes(url.protocol) && url.pathname.startsWith("/chat/")
        }))
      } catch {
        // Older hosts may serve the app shell for unknown paths.
      } finally {
        if (running && !controller.signal.aborted) timer = window.setTimeout(refresh, 8000)
      }
    }
    void refresh()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [chatId, running])
  if (!links.length) return null
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="none" className="h-9 shrink-0 gap-1 px-1.5 text-xs"
          title="Delegated conversations" aria-label={`Delegated conversations (${links.length})`}>
          <Network className="size-4" />{links.length}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[60vh] max-w-[90vw] overflow-y-auto p-2">
        <h2 className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Delegated conversations</h2>
        {links.map(({url,label,turns}) => (
          <a key={url} href={url} target="_blank" rel="noopener noreferrer"
            className="flex items-center gap-2 rounded-md p-2 hover:bg-muted">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{label}</span>
              <span className="block text-xs text-muted-foreground">
                {turns} {turns === 1 ? "turn" : "turns"} · {url.split("/").at(-1)?.slice(0,8)}
              </span>
            </span>
            <ExternalLink className="size-4" />
          </a>
        ))}
      </PopoverContent>
    </Popover>
  )
}
