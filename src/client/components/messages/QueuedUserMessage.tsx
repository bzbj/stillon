import { useState } from "react"
import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import type { QueuedChatMessage } from "../../../shared/types"
import { Button } from "../ui/button"
import { createMarkdownComponents, localFileMarkdownUrlTransform } from "./shared"
import { ArrowUp, Loader2, X } from "lucide-react"

interface QueuedUserMessageProps {
  message: QueuedChatMessage
  onRemove: () => void
  onSendNow: () => void
  onUpdate?: (id: string, patch: { content?: string; move?: "up" | "down"; targetId?: string }) => Promise<boolean>
  canMoveUp?: boolean
  canMoveDown?: boolean
}

export function QueuedUserMessage({ message, onRemove, onSendNow, onUpdate, canMoveUp, canMoveDown }: QueuedUserMessageProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const busy = message.sendingNow || message.deliveryUnconfirmed
  const action = onUpdate ? "Steer" : "Send now"
  return (
    <div className="flex justify-end py-2"
      onDragOver={event => {
        if (onUpdate && event.dataTransfer.types.includes("application/x-stillon-queue")) event.preventDefault()
      }}
      onDrop={event => {
        const id = event.dataTransfer.getData("application/x-stillon-queue")
        if (!id || !onUpdate) return
        event.preventDefault()
        if (id !== message.id) void onUpdate(id, { targetId: message.id })
      }}>
      <div className="flex max-w-[85%] sm:max-w-[80%] flex-col items-end gap-1.5">
        {message.attachments.length > 0 ? (
          <div className="flex flex-wrap justify-end gap-2">
            {message.attachments.map((attachment) => (
              <div
                key={attachment.id}
                className="max-w-[220px] rounded-xl border border-dashed border-border bg-transparent px-3 py-2 text-left"
              >
                <div className="truncate text-[13px] font-medium text-foreground">{attachment.displayName}</div>
                <div className="truncate text-[11px] text-muted-foreground">{attachment.mimeType}</div>
              </div>
            ))}
          </div>
        ) : null}
        {message.deliveryUnconfirmed && !message.sendingNow && (
          <span className="text-xs text-destructive">Delivery unconfirmed · Check before resending</span>
        )}
        {onUpdate && !busy && !message.asyncQuestionSubmissionId && (
          <div className="flex flex-wrap items-center justify-end gap-3 text-xs text-muted-foreground">
            {draft === null ? <>
              <span draggable className="cursor-grab" title="Drag to reorder"
                onDragStart={event => event.dataTransfer.setData("application/x-stillon-queue", message.id)}>Queued</span>
              <button type="button" onClick={() => setDraft(message.content)}>Edit</button>
              {canMoveUp && <button type="button" onClick={() => void onUpdate(message.id, { move: "up" })}>Move up</button>}
              {canMoveDown && <button type="button" onClick={() => void onUpdate(message.id, { move: "down" })}>Move down</button>}
            </> : <>
              <textarea aria-label="Edit queued message" className="w-full rounded border p-2 text-base text-foreground"
                value={draft} onChange={event => setDraft(event.target.value)} />
              <button type="button" onClick={() => setDraft(null)}>Cancel</button>
              <button type="button" disabled={!draft.trim()} onClick={async () => {
                if (await onUpdate(message.id, { content: draft })) setDraft(null)
              }}>Save</button>
            </>}
          </div>
        )}
        {message.content || onUpdate ? (
          <div className="relative group">

              <div className="grid grid-cols-[1fr_auto] items-end gap-2.5 rounded-[20px] border border-dashed border-border bg-transparent pl-3.5 pr-1.5 py-1.5 prose prose-sm prose-invert text-left text-primary [&_p]:whitespace-pre-line">
                <div>
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  components={createMarkdownComponents()}
                  urlTransform={localFileMarkdownUrlTransform}
                >
                  {message.content}
                </Markdown>
                </div>
                  <Button
                  type="button"
                  variant="default"
                  size="none"
                  className="rounded-full size-[24px] bg-muted text-muted-foreground border border-primary/10 group-hover:!text-primary hover:bg-muted/60"
                  onClick={onSendNow}
                  disabled={busy || draft !== null}
                  title={action}
                  aria-label={message.sendingNow ? "Sending" : action}
                >
                  {message.sendingNow ? (
                    <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : (
                    <ArrowUp className="size-3.5" aria-hidden="true" />
                  )}
                </Button>

              
            </div>
            <Button
              type="button"
              variant="none"
              size="none"
              className="max-sm:opacity-100 max-sm:scale-100 opacity-0 scale-[0.1] group-hover:scale-[1.0] group-hover:opacity-100 !p-0.5 border rounded-full text-xs font-medium text-muted-foreground hover:text-foreground gap-0.5 absolute top-0 left-0 bg-background -translate-x-[28%] -translate-y-[28%]"
              aria-label="Remove queued message"
              disabled={message.sendingNow}
              onClick={onRemove}
            >
              <X className="size-3"/>
            </Button>

            {/* <Button
              type="button"
              variant="none"
              size="none"
              className="!p-1 border rounded-full text-xs font-medium text-muted-foreground hover:text-foreground gap-0.5 absolute top-0 right-0 bg-background translate-x-[30%] -translate-y-[30%]"
              onClick={onSendNow}
            >
              <ArrowUp className="size-3"/>
            </Button> */}
          </div>
          
        ) : null}

      </div>
    </div>
  )
}
