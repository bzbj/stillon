import { useEffect, useState } from "react"
import type { TaskCard, TaskQuestion } from "../../../shared/task-followup"
import { ExternalLink, Network } from "lucide-react"
import { Button } from "../ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"

type Link = { url: string; label: string; turns: number }

function Answer({ item, send, busy }: { item: TaskQuestion; send: (values: string[]) => void; busy: boolean }) {
  const [values, setValues] = useState<string[]>(() => item.questions.map(() => ""))
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        send(values)
      }}
    >
      {item.questions.map((q, i) => {
        const change = (value: string) => setValues((old) => old.map((v, k) => (k === i ? value : v)))
        return (
          <fieldset disabled={busy} key={i} className="space-y-1">
            <legend className="font-medium">{q.title}</legend>
            {q.options?.map((option, j) => (
              <button
                key={j}
                type="button"
                className="mr-1 rounded border px-2 py-1 hover:bg-muted"
                aria-pressed={values[i] === option}
                onClick={() => change(option)}
              >
                {option}
              </button>
            ))}
            <textarea
              aria-label={q.title}
              className="block w-full rounded border bg-transparent p-1"
              maxLength={4000}
              value={values[i]}
              onChange={(e) => change(e.target.value)}
            />
          </fieldset>
        )
      })}
      <Button size="sm" disabled={busy || values.some((v) => !v.trim())} type="submit">
        Send answer
      </Button>
    </form>
  )
}
const states: Record<string, string> = {
  ready: "Review queued",
  starting: "Starting review",
  started: "Review started",
  manual: "Open task to check",
  offline: "Waiting for result",
  check: "Check original task",
}
function statusOf(card: TaskCard) {
  return (
    states[card.delivery] ??
    (card.questions.length ? "Needs your answer" : card.state === "completed" ? "Run finished" : card.state)
  )
}

export function DelegatedConversations({ chatId, running }: { chatId: string; running: boolean }) {
  const [links, setLinks] = useState<Link[]>([])
  const [cards, setCards] = useState<TaskCard[]>([])
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const path = "/api/chats/" + encodeURIComponent(chatId) + "/task-deliveries"
  async function act(taskId: string, action: object) {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId, ...action }),
      })
      if (!r.ok) throw Error()
      setCards(await r.json())
    } catch {
      setError("Could not confirm the change. Check the original task.")
    } finally {
      setBusy(false)
      setVersion((v) => v + 1)
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    async function refresh() {
      let pending = true
      try {
        const response = await fetch("/api/chats/" + encodeURIComponent(chatId) + "/delegations", {
          signal: controller.signal,
          cache: "no-store",
        })
        if (!response.ok) {
          pending = response.status >= 500
          return
        }
        const data: Link[] = await response.json()
        pending = false
        if (data.length) {
          pending = true
          const inbox = await fetch(path, { signal: controller.signal, cache: "no-store" })
          if (inbox.ok && inbox.headers.get("content-type")?.includes("json")) {
            const entries: TaskCard[] = await inbox.json()
            pending = entries.some((c) => ["waiting", "ready", "starting", "offline"].includes(c.delivery))
            if (!controller.signal.aborted) setCards(entries)
          } else pending = inbox.status >= 500
        }
        if (!controller.signal.aborted)
          setLinks(
            data.filter((link) => {
              const url = new URL(link.url, window.location.origin)
              return ["http:", "https:"].includes(url.protocol) && url.pathname.startsWith("/chat/")
            }),
          )
      } catch {
        // Older hosts may serve the app shell for unknown paths.
      } finally {
        if ((running || pending) && !controller.signal.aborted) timer = window.setTimeout(refresh, 8000)
      }
    }
    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [chatId, running, version, path])
  if (!links.length) return null
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="none"
          className="h-9 shrink-0 gap-1 px-1.5 text-xs"
          title="Delegated conversations"
          aria-label={`Delegated conversations (${links.length})`}
        >
          <Network className="size-4" />
          {links.length}
          {cards.length > 0 && (
            <span aria-live="polite" className="max-w-36 truncate">
              {statusOf(cards.find((c) => c.questions.length) ?? cards[0]!)}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[60vh] max-w-[90vw] overflow-y-auto p-2">
        <h2 className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Delegated conversations</h2>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {cards.map((card) => (
          <section key={card.taskId} className="space-y-2 break-words border-b p-2 text-sm">
            <div className="font-medium">{card.label}</div>
            <span className="text-xs text-muted-foreground">{statusOf(card)}</span>
            {card.canCancel && (
              <button
                type="button"
                disabled={busy}
                className="ml-2 text-xs underline"
                onClick={() => void act(card.taskId, { action: "stop" })}
              >
                Cancel review
              </button>
            )}
            {card.text && <p className="max-h-48 overflow-auto whitespace-pre-wrap">{card.text}</p>}
            {card.delivery === "waiting" &&
              card.questions.map((q) => (
                <Answer
                  key={q.messageId}
                  item={q}
                  busy={busy}
                  send={(values) =>
                    void act(card.taskId, {
                      action: "answer",
                      messageId: q.messageId,
                      values,
                      operationId: Date.now() + "-" + crypto.randomUUID(),
                    })
                  }
                />
              ))}
          </section>
        ))}
        {links.map(({ url, label, turns }) => (
          <a
            key={url}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 rounded-md p-2 hover:bg-muted"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{label}</span>
              <span className="block text-xs text-muted-foreground">
                {turns} {turns === 1 ? "turn" : "turns"} · {url.split("/").at(-1)?.slice(0, 8)}
              </span>
            </span>
            <ExternalLink className="size-4" />
          </a>
        ))}
      </PopoverContent>
    </Popover>
  )
}
