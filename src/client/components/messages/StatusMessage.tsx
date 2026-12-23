import { Activity, Minimize } from "lucide-react"
import type { ProcessedStatusMessage } from "./types"
import { MetaRow, MetaLabel } from "./shared"

interface Props {
  message: ProcessedStatusMessage
}

const STATUS_LABELS: Record<string, string> = {
  compacting: "Compacting...",
}

export function StatusMessage({ message }: Props) {
  if (message.activityKey) return (
    <MetaRow className="flex items-start gap-2 text-sm text-muted-foreground">
      <Activity className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{message.status}</span>
    </MetaRow>
  )
  const label = STATUS_LABELS[message.status] || message.status

  return (
    <MetaRow className={`grid grid-cols-[auto_1fr] items-center gap-1.5 text-sm animate-pulse`}>

      <div className={`w-5 h-5 relative flex items-center justify-center`}>


        <Minimize className={`h-4.5 w-4.5 text-muted-foreground`} />
      </div>
      <MetaLabel className={`text-left transition-opacity duration-200 truncate`}>{label}</MetaLabel>


    </MetaRow>
  )
}
