import type { HydratedTranscriptMessage } from "../../../shared/types"
import { useEffect, useState } from "react"
import { Loader2, X } from "lucide-react"
import { ShinyLabel } from "../ui/animated-shiny-text"
import { MetaRow, MetaContent } from "./shared"

const THINKING_LABELS = [
  "Connecting the dots…", "Still thinking…", "Finding the thread…",
  "Pondering…", "Piecing it together…", "Seeing the bigger picture…",
]

export function workingLabel(step: number, latest?: HydratedTranscriptMessage) {
  if (latest?.kind === "assistant_text" && latest.finalAnswer) return "Finishing touches…"
  if (step === 0) return "On it…"
  // Keep the brand line for two intervals between shorter activity hints.
  if (step % 3 !== 1) return "Still on it…"
  if (latest && !latest.hidden &&
      ((latest.kind === "tool_summary" && latest.pending) ||
       (latest.kind === "tool" && latest.result === undefined)) && !latest.isError) {
    if (latest.toolKind === "web_search") return step === 1 ? "Looking into it…" : "Digging deeper…"
    if (latest.toolKind === "write_file" || latest.toolKind === "edit_file") return "Taking shape…"
  }
  return THINKING_LABELS[Math.floor(step / 3) % THINKING_LABELS.length]
}

function WorkingLabel({ latest }: { latest?: HydratedTranscriptMessage }) {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setStep(value => value + 1), 12_000)
    return () => clearInterval(timer)
  }, [])
  return <ShinyLabel role="status" className="working-label mx-0 text-sm">{workingLabel(step, latest)}</ShinyLabel>
}

const STATUS_LABELS: Record<string, string> = {
  connecting: "Connecting...",
  acquiring_sandbox: "Booting...",
  initializing: "Initializing...",
  starting: "Starting...",
  waiting_for_user: "Waiting...",
  stopping: "Stopping...",
  stop_failed: "Could not stop. Click Stop to retry.",
  failed: "Failed",
}

interface ProcessingMessageProps {
  beforeQueue?: boolean
  status?: string
  latest?: HydratedTranscriptMessage
}

export function ProcessingMessage({ status, latest, beforeQueue }: ProcessingMessageProps) {
  const label = status && STATUS_LABELS[status]
  const isFailed = status === "failed" || status === "stop_failed"

  return (
    // Move 8px of the preceding row’s padding below the status without resizing the list footer.
    <MetaRow className={beforeQueue ? "ml-[1px] relative -top-2" : "ml-[1px]"}>
      <MetaContent>
        {!label ? (
          <WorkingLabel latest={latest} />
        ) : (
          <>
            {isFailed ? (
              <X className="size-4.5 text-red-500" />
            ) : (
              <Loader2 className="size-4.5 motion-safe:animate-spin text-muted-icon" />
            )}
            <span role="status" className="text-sm text-muted-foreground">{label}</span>
          </>
        )}
      </MetaContent>
    </MetaRow>
  )
}
