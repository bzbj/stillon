import { ChevronRight } from "lucide-react"
import { ToolCallMessage } from "./ToolCallMessage"
import { MetaRow, MetaLabel } from "./shared"
import { AnimatedShinyText } from "../ui/animated-shiny-text"
import type { ProcessedToolCall } from "./types"
import type { HydratedTranscriptMessage } from "../../../shared/types"

interface Props {
  messages: HydratedTranscriptMessage[]
  isLoading: boolean
  localPath?: string | null
  expanded: boolean
  onExpandedChange: (next: boolean) => void
}

export function CollapsedToolGroup({ messages, isLoading, localPath, expanded, onExpandedChange }: Props) {
  // Check if any tool in the group is still in progress
  const anyInProgress = messages.some(msg => {
    if (msg.kind === "tool_summary") return msg.pending
    const processed = msg as ProcessedToolCall
    return processed.result === undefined
  })

  const showLoadingState = anyInProgress && isLoading

  return (
    <MetaRow className="w-full">
      <div className="flex flex-col w-full">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => onExpandedChange(!expanded)}
          className={`group cursor-pointer grid grid-cols-[auto_1fr] items-center gap-1 text-sm ${!expanded && !showLoadingState ? "hover:opacity-60 transition-opacity" : ""}`}
        >
          <div className="grid grid-cols-[auto_1fr] items-center gap-1.5">
            <div className="w-5 h-5 relative flex items-center justify-center">
              <ChevronRight
                className={`h-4.5 w-4.5 text-muted-icon transition-all duration-200 ${expanded ? "rotate-90" : ""}`}
              />
            </div>
            <MetaLabel className="text-left">
              <AnimatedShinyText animate={showLoadingState}>Activity details</AnimatedShinyText>
            </MetaLabel>
          </div>
        </button>
        {expanded && (
          <div className="my-4 flex flex-col gap-3">
            {messages.some((message) => message.kind === "tool_summary") ? (
              <MetaLabel className="pl-7 text-left">Loading tool details…</MetaLabel>
            ) : messages.map(msg => (
              <ToolCallMessage
                key={msg.id}
                message={msg as ProcessedToolCall}
                isLoading={isLoading}
                localPath={localPath}
              />
            ))}
            {messages.length > 5 && (
              <button
                onClick={() => onExpandedChange(false)}
                className="cursor-pointer grid grid-cols-[auto_1fr] items-center gap-1 text-xs hover:opacity-80 transition-opacity"
              >
                <div className="grid grid-cols-[auto_1fr] items-center gap-1.5">
                  <div className="w-5 h-5 relative flex items-center justify-center">
                    <ChevronRight className="h-4.5 w-4.5 text-muted-icon -rotate-90" />
                  </div>
                  <MetaLabel className="text-left">Collapse</MetaLabel>
                </div>
              </button>
            )}
          </div>
        )}
      </div>
    </MetaRow>
  )
}
