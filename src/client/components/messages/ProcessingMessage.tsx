import { useState } from "react"
import { Loader2, X } from "lucide-react"
import { ShinyLabel } from "../ui/animated-shiny-text"
import { MetaRow, MetaContent } from "./shared"

const WORKING_LABELS = [
  "Working…", "Thinking it through…", "Connecting the dots…",
  "Putting it together…", "Mulling it over…", "On it…",
]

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
  status?: string
}

export function ProcessingMessage({ status }: ProcessingMessageProps) {
  const [workingLabel] = useState(() => WORKING_LABELS[Math.floor(Math.random() * WORKING_LABELS.length)])
  const label = status && STATUS_LABELS[status]
  const isFailed = status === "failed" || status === "stop_failed"

  return (
    <MetaRow className="ml-[1px]">
      <MetaContent>
        {!label ? (
          <ShinyLabel role="status" className="working-label mx-0 text-sm">{workingLabel}</ShinyLabel>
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
