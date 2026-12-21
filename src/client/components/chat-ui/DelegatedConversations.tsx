import { useEffect, useState, useMemo } from "react"
import type { TaskCard, TaskQuestion } from "../../../shared/task-followup"
import type { WorkspaceProposal } from "../../../shared/workspace-target"
import type { HydratedTranscriptMessage } from "../../../shared/types"
import { Button } from "../ui/button"
import { TextMessage } from "../messages/TextMessage"
import { Laptop } from "lucide-react"

function Answer({
  item,
  send,
  busy,
}: {
  item: TaskQuestion
  send: (values: string[]) => void
  busy: boolean
}) {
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
  if (card.takenOver) return "User took over the conversation. Delegation ended."
  if (card.state === "cancelled") return "Delegation cancelled"
  return (
    (card.delivery === "check" && card.state === "completed" ? "Automatic review unavailable" : states[card.delivery]) ??
    (card.questions.length ? "Needs your answer" : card.state === "completed" ? "Run finished" : card.state)
  )
}

type Link = { task: string; label: string; url: string }
type Origin = {message:string; label:string; url?:string}
type Inbox = { origins?:Origin[]; cards: TaskCard[]; proposal: WorkspaceProposal | null; links: Link[] }
type Delivery = { card?: TaskCard; proposal?: WorkspaceProposal; link?: Link }

export const updateWorkspaceReplies = () => window.dispatchEvent(new Event("workspace-replies"))

export function useWorkspaceReplies(
  chat: string | null,
  messages: HydratedTranscriptMessage[],
  running: boolean,
) {
  const [current, setCurrent] = useState<{ chat: string; value: Inbox }>()
  useEffect(() => {
    if (!chat) return
    let timer: number | undefined
    let controller: AbortController | undefined
    const read = async () => {
      window.clearTimeout(timer)
      controller?.abort()
      const c = (controller = new AbortController())
      let wait = 5000
      try {
        if (document.hidden) return
        const r = await fetch("/api/chats/" + encodeURIComponent(chat) + "/workspace-dispatch", {
          cache: "no-store",
          signal: c.signal,
        })
        if (!r.ok) {
          if (!c.signal.aborted) setCurrent(undefined)
          return
        }
        const value: Inbox = await r.json()
        if (c.signal.aborted) return
        setCurrent((old) =>
          old?.chat === chat && JSON.stringify(old.value) === JSON.stringify(value) ? old : { chat, value },
        )
        wait = running || value.proposal || value.cards.some((c) => c.delivery === "waiting") ? 1800 : 30000
      } catch {
        /* retry after reconnect */
      } finally {
        if (!c.signal.aborted) timer = window.setTimeout(read, wait)
      }
    }
    void read()
    window.addEventListener("workspace-replies", read)
    document.addEventListener("visibilitychange", read)
    return () => {
      controller?.abort()
      window.clearTimeout(timer)
      window.removeEventListener("workspace-replies", read)
      document.removeEventListener("visibilitychange", read)
    }
  }, [chat, running])
  return useMemo(() => {
    const deliveries = new Map<string, Delivery>()
    const origins = new Map<string,Origin>()
    if (!chat || current?.chat !== chat) return { items: messages, deliveries, origins }
    for (const origin of current.value.origins ?? []) origins.set(origin.message,origin)
    const { cards, links, proposal } = current.value
    const items = messages.slice()
    const add = (id: string, time: number | undefined, d: Delivery) => {
      deliveries.set(id, d)
      items.push({
        kind: "assistant_text",
        text: "Workspace",
        finalAnswer: true,
        id,
        timestamp: new Date(time ?? 0).toISOString(),
      })
    }
    for (const c of cards.slice().reverse()) {
      const key = "workspace:" + c.taskId
      if (c.prompt && c.mode !== "interpret")
        items.push({
          id: key + ":prompt",
          kind: "user_prompt",
          content: "@" + c.label + "\n" + c.prompt,
          timestamp: new Date(c.sentAt ?? 0).toISOString(),
        })
      add(key, c.receivedAt ?? c.sentAt, { card: c })
    }
    for (const l of links)
      if (!cards.some((c) => c.taskId === l.task)) add("legacy:" + l.task, 0, { link: l })
    if (proposal) add("proposal:" + proposal.id, Date.now(), { proposal })
    items.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    return { items, deliveries, origins }
  }, [chat, current, messages])
}

export function DelegationOrigin({origin}: {origin?:Origin}) {
  if (!origin) return null
  return (
    <div className="mb-1.5 flex justify-end gap-1 text-xs text-muted-foreground">
      <span>Delegated by</span>
      {origin.url && /^\/chat\/[\w-]+$/.test(origin.url)
        ? <a className="truncate underline underline-offset-2" href={origin.url}>{origin.label}</a>
        : <span className="truncate">{origin.label}</span>}
    </div>
  )
}

function Source({ url, label }: { url?: string; label: string }) {
  const safe = url && (/^\/chat\/[\w-]+$/.test(url) || /^https?:\/\/[^/]+\/chat\/[\w-]+$/.test(url))
  return (
    <div className="mb-2 flex items-center gap-2 break-all text-sm text-muted-foreground">
      <Laptop className="size-4 shrink-0" />
      {safe ? (
        <a className="hover:underline" href={url} target="_blank" rel="noreferrer">
          {label}
        </a>
      ) : (
        label
      )}
    </div>
  )
}

export function WorkspaceReply({ chat, item }: { chat: string; item: Delivery }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const { card, proposal, link } = item
  async function act(data: object) {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const response = await fetch(
        "/api/chats/" + encodeURIComponent(chat) + (proposal ? "/workspace-dispatch" : "/task-deliveries"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ taskId: card?.taskId ?? link?.task, ...data }),
        },
      )
      if (!response.ok) throw Error()
      updateWorkspaceReplies()
    } catch {
      setError("Could not confirm the change. Check the original workspace.")
    } finally {
      setBusy(false)
    }
  }
  if (link) return <div>
    <Source {...link} />
    <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act({ action: "dismiss" })}>
      Remove from this chat
    </Button>
    {error && <p role="alert">{error}</p>}
  </div>
  return (
    <div className="space-y-2">
      {proposal && (
        <>
          <Source label={"Send to " + proposal.label + "?"} />
          <p className="break-all text-xs text-muted-foreground">{proposal.scope}</p>
          <p className="whitespace-pre-wrap break-words">{proposal.text}</p>
          <Button size="sm" disabled={busy} onClick={() => void act({ proposal: proposal.id, allow: true })}>
            Send text
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void act({ proposal: proposal.id, allow: false })}
          >
            Decline
          </Button>
        </>
      )}
      {card && (
        <>
          <Source label={card.label} url={card.url} />
          {card.state === "completed" && (
            <div className="text-sm font-medium" role="status">Task completed</div>
          )}
          <details className="group text-sm">
            <summary className="cursor-pointer text-primary underline underline-offset-4">
              View {card.label} task details
            </summary>
            {card.prompt && (
              <div className="whitespace-pre-wrap break-words border-l-2 pl-2 text-xs text-muted-foreground">↳ {card.prompt}</div>
            )}
            {card.text && (
              <TextMessage
                remote
                message={{ id: card.taskId, kind: "assistant_text", text: card.text, timestamp: "" }}
              />
            )}
            {card.text.length >= 16000 && <p>Open the source for the full reply.</p>}
          </details>
          {(card.state !== "completed" || card.questions.length > 0 || card.canCancel ||
            ["starting","check","manual","offline"].includes(card.delivery)) && (
            <span className="text-sm text-muted-foreground" role="status">
              {card.delivery === "waiting" && !card.questions.length ? "Working…" : statusOf(card)}
            </span>
          )}
          {card.delivery === "waiting" &&
            card.questions.map((q) => (
              <Answer
                key={q.messageId}
                item={q}
                busy={busy}
                send={(values) =>
                  void act({
                    action: "answer",
                    messageId: q.messageId,
                    values,
                    operationId: Date.now() + "-" + crypto.randomUUID(),
                  })
                }
              />
            ))}
          {card.canCancel && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act({ action: "stop" })}>
              Cancel review
            </Button>
          )}
          {["waiting", "offline"].includes(card.delivery) && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act({ action: "cancel" })}>
              Stop
            </Button>
          )}
          {(["received","started"].includes(card.delivery) && !card.questions.length) ||
          ["check", "manual", "offline"].includes(card.delivery) ? (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act({ action: "dismiss" })}>
              Remove
            </Button>
          ) : null}
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
