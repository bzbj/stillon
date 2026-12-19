import type { ContextWindowUpdatedEntry, ToolSummaryEntry, TranscriptEntry } from "../shared/types"
import { SPECIAL_TRANSCRIPT_TOOL_NAMES } from "../shared/transcript-history"

// A provider can interleave calls. Keep only display metadata until each one
// finishes. The provider owns its execution context and resume token.
export class TranscriptRetention {
  private readonly pending = new Map<string, ToolSummaryEntry>()
  private readonly interactive = new Set<string>()
  private usage?: ContextWindowUpdatedEntry

  live(): TranscriptEntry[] {
    const rows: TranscriptEntry[] = [...this.pending.values()]
    if (this.usage) rows.push(this.usage)
    return rows
  }

  finish(): TranscriptEntry[] {
    const rows = this.live().map(row => row.kind === "tool_summary"
      ? { ...row, pending: undefined, incomplete: true } : row)
    this.pending.clear()
    this.interactive.clear()
    this.usage = undefined
    return rows
  }

  accept(entry: TranscriptEntry): TranscriptEntry[] {
    // Claude debug envelopes can contain sibling tool blocks, even on text.
    const { debugRaw: _debug, ...row } = entry
    switch (row.kind) {
      case "tool_call": {
        const { toolId, toolName, toolKind } = row.tool
        if (SPECIAL_TRANSCRIPT_TOOL_NAMES.has(toolName) || toolKind === "ask_user_question"
          || toolKind === "exit_plan_mode" || toolKind === "todo_write") {
          this.interactive.add(toolId)
          return [row]
        }
        this.pending.set(toolId, {
          kind: "tool_summary", _id: row._id, createdAt: row.createdAt,
          hidden: row.hidden, messageId: row.messageId, toolId, toolName, toolKind,
          summaryOnly: true, pending: true,
        })
        return []
      }
      case "tool_result": {
        if (this.interactive.delete(row.toolId)) return [row]
        const call = this.pending.get(row.toolId)
        if (!call) return []
        this.pending.delete(row.toolId)
        return [{ ...call, pending: undefined, isError: row.isError || undefined }]
      }
      case "context_window_updated":
        // Cumulative snapshot, not a delta. Billing statistics have their own journal.
        this.usage = row
        return []
      case "result":
      case "interrupted":
      case "context_cleared":
        return [...this.finish(), row]
      case "compact_boundary": {
        const usage = this.usage
        this.usage = undefined
        return usage ? [usage, row] : [row]
      }
      case "system_init":
        return [entry]
      default:
        return [row]
    }
  }
}
