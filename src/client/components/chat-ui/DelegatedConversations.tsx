import { useEffect, useState, useMemo, useRef } from "react"
import type { TaskCard, TaskQuestion } from "../../../shared/task-followup"
import type { WorkspaceProposal } from "../../../shared/workspace-target"
import { updateWorkspaceReplies, watchWorkspaceInbox, type WorkspaceInbox as Inbox } from "../../app/workspaceInbox"
import type { HydratedTranscriptMessage } from "../../../shared/types"
import { Button } from "../ui/button"
import { TextMessage } from "../messages/TextMessage"
import { Check, ChevronRight, Laptop, Paperclip } from "lucide-react"

function Answer({
  item,
  recipient,
  send,
  busy,
}: {
  item: TaskQuestion
  recipient: string
  send: (values: string[]) => void
  busy: boolean
}) {
  const [values, setValues] = useState<string[]>(() => item.questions.map(() => ""))
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy || values.some(v => !v.trim())) return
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
                className="mr-1 rounded border px-2 py-1 hover:bg-muted aria-pressed:bg-primary aria-pressed:text-primary-foreground"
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
      <Button size="sm" className="max-w-full" disabled={busy || values.some((v) => !v.trim())} type="submit">
        <span className="truncate">Send answer to {recipient}</span>
      </Button>
    </form>
  )
}
function statusOf(card: TaskCard) {
  if (card.takenOver) return "User took over the conversation. Delegation ended."
  if (card.delivery === "manual") return "Check original task"
  if (card.delivery === "offline") return "Waiting to reconnect"
  if (card.delivery === "check" && card.state !== "completed") return "Check original task"
  if (card.questions.length) return "Needs your answer"
  if (card.state === "cancelled") return "Task stopped"
  if (card.state === "failed") return "Task failed"
  if (card.state === "completed") return card.text ? "Replied" : "Task completed"
  return "Waiting for reply"
}

export function taskTitle(card: TaskCard) {
  const text = card.prompt?.trim().replace(/\s+/g, " ")
  if (!text) return card.label
  const chars = Array.from(text)
  return chars.length <= 84 ? text : chars.slice(0, 52).join("") + "…" + chars.slice(-22).join("")
}

type Link = Inbox["links"][number]
type Origin = NonNullable<Inbox["origins"]>[number]
type Delivery = { activity?: NonNullable<Inbox["activity"]>[number]; card?: TaskCard; proposal?: WorkspaceProposal; link?: Link; number?: number }

export function useWorkspaceInbox(chat: string | null, running: boolean, connected = true) {
  const [current, setCurrent] = useState<{ chat: string; value: Inbox }>()
  const watch = useRef<ReturnType<typeof watchWorkspaceInbox> | null>(null)
  useEffect(() => {
    if (!chat) {
      setCurrent(undefined)
      return
    }
    const reader = watchWorkspaceInbox(chat, value => {
      if (!value) return setCurrent(undefined)
      setCurrent(old => old?.chat === chat && JSON.stringify(old.value) === JSON.stringify(value)
        ? old : { chat, value })
    })
    watch.current = reader
    return () => {
      reader.dispose()
      watch.current = null
    }
  }, [chat])
  useEffect(() => { watch.current?.status(running, connected) }, [chat, running, connected])
  const inbox = chat && current?.chat === chat ? current.value : undefined
  const connection = inbox?.connection
  async function disconnect() {
    if (!chat || !connection) return
    try {
      const response = await fetch("/api/chats/" + encodeURIComponent(chat) + "/workspace-dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ disconnect: connection.requestId }),
      })
      if (!response.ok) throw Error("Could not disconnect. Check the selected workspace and try again.")
      setCurrent(old => old?.chat === chat && old.value.connection?.requestId === connection.requestId
        ? { chat, value: { ...old.value, connection: undefined } } : old)
    } finally {
      updateWorkspaceReplies(chat)
    }
  }
  return { inbox, refresh: () => watch.current?.refresh() ?? Promise.resolve(), connection: connection && { ...connection, disconnect } }
}

export function useWorkspaceReplies(inbox: Inbox | undefined, messages: HydratedTranscriptMessage[]) {
  return useMemo(() => {
    const deliveries = new Map<string, Delivery>()
    const origins = new Map<string,Origin>()
    if (!inbox) return { items: messages, deliveries, origins }
    for (const origin of inbox.origins ?? []) origins.set(origin.message,origin)
    const { cards, links, proposal } = inbox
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
    for (const activity of inbox.activity ?? [])
      add("activity:" + activity.id, activity.at, { activity })
    const firstByTitle = new Map<string, Delivery>()
    for (const c of cards.slice().reverse()) {
      const key = "workspace:" + c.taskId
      // Requests composed by the agent belong in the task, never in a user bubble.
      const item: Delivery = { card: c }
      const heading = JSON.stringify([c.label, taskTitle(c).slice(0, 32)])
      const previous = firstByTitle.get(heading)
      if (previous) {
        previous.number ??= 1
        item.number = previous.number + 1
      }
      firstByTitle.set(heading, item)
      add(key, c.receivedAt ?? c.sentAt, item)
    }
    for (const l of links)
      if (!cards.some((c) => c.taskId === l.task)) add("legacy:" + l.task, 0, { link: l })
    if (proposal) add("proposal:" + proposal.id, Date.now(), { proposal })
    items.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
    return { items, deliveries, origins }
  }, [inbox, messages])
}

export function DelegationOrigin({ origin, sharedAgentTask }: { origin?: Origin; sharedAgentTask?: boolean }) {
  if (sharedAgentTask) {
    return <div className="mb-1.5 flex justify-end text-xs text-muted-foreground">Task from another agent</div>
  }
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
  const [confirmStop, setConfirmStop] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [answered, setAnswered] = useState<string[]>([])
  const { card, proposal, link } = item
  async function act(data: { action?: string; messageId?: string; values?: string[]; operationId?: string; proposal?: string; allow?: boolean }) {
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
      if (data.action === "cancel") setStopping(true)
      if (data.messageId) setAnswered(old => [...old, data.messageId!])
      updateWorkspaceReplies(chat)
    } catch {
      setError(data.action === "cancel" ? "Stop unconfirmed. Check the original task." : "Could not confirm the change. Check the original workspace.")
    } finally {
      setConfirmStop(false)
      setBusy(false)
    }
  }
  if (item.activity) return (
    <div className="rounded-xl border px-3 py-2 text-sm [overflow-wrap:anywhere]">
      <strong className="font-semibold">{item.activity.label}</strong>
      <span className="text-muted-foreground"> · {item.activity.summary}</span>
    </div>
  )
  if (link) return <div>
    <Source {...link} />
    <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act({ action: "dismiss" })}>
      Hide from chat
    </Button>
    {error && <p role="alert">{error}</p>}
  </div>
  const canStop = card && !card.takenOver && ["waiting", "offline"].includes(card.delivery)
  const replied = card && statusOf(card) === "Replied"
  const recipient = card?.label.split(" · ").slice(1).join(" · ") || card?.label || "workspace"
  return (
    <div className="space-y-2 [overflow-wrap:anywhere]">
      {proposal && (
        <>
          <Source label={"Send to " + proposal.label + "?"} />
          <p className="whitespace-pre-wrap break-words rounded-lg border px-3 py-2 text-sm">{proposal.scope}</p>
          <p className="whitespace-pre-wrap break-words">{proposal.text}</p>
          <Button size="sm" disabled={busy} onClick={() => void act({ proposal: proposal.id, allow: true })}>
            {proposal.scope === "Shared · new text task" ? "Send text" : "Approve and send"}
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
        <div className="rounded-xl border bg-background px-3 py-2 text-sm">
          <details className="group">
            <summary className="cursor-pointer list-none space-y-2 py-1 [&::-webkit-details-marker]:hidden">
              <span className="flex items-start justify-between gap-3">
                <span className="line-clamp-2 min-w-0 font-semibold" title={card.label}>
                  {item.number && <span className="mr-1.5 text-muted-foreground">#{item.number}</span>}
                  {recipient}{card.prompt?.trim() && <> · {taskTitle(card)}</>}
                </span>
                <span role="status" className={"inline-flex max-w-[45%] shrink-0 items-center gap-1 text-right text-xs " +
                  (replied ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>
                  {replied && <Check aria-hidden className="size-3.5" />}
                  {canStop && stopping ? "Stop requested" : statusOf(card)}
                </span>
              </span>
              {card.state === "completed" && !card.questions.length && card.text && (
                <span className="line-clamp-2 group-open:hidden">{card.text.slice(0, 180)}</span>
              )}
              {card.resultError ? <span className="text-xs text-amber-700 dark:text-amber-400">File delivery incomplete</span>
                : !!card.resultFiles?.length && <span className="text-xs">Saved here · {card.resultFiles.map(f=>f.name).join(", ")}</span>}
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {!!card.files?.length && (
                  <span className="flex min-w-0 items-center gap-1">
                    <Paperclip className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate">{card.verified?.length ? "Verified by" : "Sent to"} {recipient} · {card.files.join(", ")}</span>
                  </span>
                )}
                <span className="ml-auto inline-flex shrink-0 items-center gap-1">
                  Details <ChevronRight aria-hidden className="size-4 group-open:rotate-90" />
                </span>
              </span>
            </summary>
            <div className="space-y-2 border-t py-2">
              <Source label={card.label} url={card.url} />
              {card.prompt && (
                <div>
                  <div className="text-xs font-medium text-muted-foreground">Sent to workspace{card.sentAt ? " · " + new Date(card.sentAt).toLocaleString() : ""}</div>
                  <p className="mt-1 whitespace-pre-wrap">{card.prompt}</p>
                </div>
              )}
              {!!card.files?.length && (
                <p className="text-sm [overflow-wrap:anywhere]">{card.verified?.length ? "Verified by" : "Sent to"} {recipient} · {card.files.join(", ")}</p>
              )}
              {!!card.resultFiles?.length && <div className="space-y-1">
                <div className="text-xs font-medium text-muted-foreground">Saved in this workspace · Verified</div>
                {card.resultFiles.map(file => <div key={file.path}>
                  <a href={file.url} download={file.name} className="underline">{file.name}</a>
                  <span className="ml-2 text-xs text-muted-foreground">{file.bytes.toLocaleString()} bytes</span>
                </div>)}
              </div>}
              {card.resultError && <div role="alert">
                <p>File delivery incomplete · {card.resultError}</p>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void act({action:"retryFiles"})}>
                  Retry files
                </Button>
              </div>}
              {card.text && (
                <div>
                  <div className="text-xs font-medium text-muted-foreground">Workspace reply</div>
                  <TextMessage remote message={{ id: card.taskId, kind: "assistant_text", text: card.text, timestamp: "" }} />
                </div>
              )}
              {card.text.length >= 16000 && <p>Open the original task for the full reply.</p>}
              {card.canCancel && !card.takenOver && (
                <div className="flex flex-wrap items-center gap-1">
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void act({ action: "stop" })}>
                    Cancel auto-review
                  </Button>
                  <span className="text-xs text-muted-foreground">Keeps the task and its reply.</span>
                </div>
              )}
              {card.delivery === "starting" && <p>Starting automatic review</p>}
              {card.delivery === "started" && <p>Automatic review started</p>}
              {((["received", "started"].includes(card.delivery) && !card.questions.length) ||
                ["check", "manual", "offline"].includes(card.delivery)) && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act({ action: "dismiss" })}>
                  Hide from chat
                </Button>
              )}
              {canStop && !stopping && (confirmStop ? (
                <div className="flex flex-wrap items-center gap-1 rounded-lg bg-muted px-2 py-1" role="group" aria-label="Confirm task stop">
                  <span className="mr-auto">Stop this task?</span>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmStop(false)}>Keep running</Button>
                  <Button size="sm" disabled={busy} onClick={() => void act({ action: "cancel" })}>Stop task</Button>
                </div>
              ) : (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmStop(true)}>Stop task</Button>
              ))}
            </div>
          </details>
          {card.delivery === "check" && card.state === "completed" && (
            <p className="text-xs text-muted-foreground">Automatic review unavailable</p>
          )}
          {card.delivery === "waiting" && !card.takenOver && !stopping &&
            card.questions.map((q) => (
              <div className="mt-2 border-t pt-2" key={q.messageId}>
                {answered.includes(q.messageId) ? <p role="status">Answer sent</p> : (
                  <Answer item={q} recipient={recipient} busy={busy}
                    send={(values) => void act({
                      action: "answer", messageId: q.messageId, values, operationId: Date.now() + "-" + crypto.randomUUID(),
                    })}
                  />
                )}
              </div>
            ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
