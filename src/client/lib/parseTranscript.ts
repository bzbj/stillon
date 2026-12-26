import { hydrateToolResult } from "../../shared/tools"
import type { HydratedToolCall, HydratedTranscriptMessage, NormalizedToolCall, TranscriptEntry } from "../../shared/types"

function createTimestamp(createdAt: number): string {
  return new Date(createdAt).toISOString()
}

function createBaseMessage(entry: TranscriptEntry) {
  return {
    id: entry._id,
    messageId: entry.messageId,
    timestamp: createTimestamp(entry.createdAt),
    hidden: entry.hidden,
  }
}

function hydrateToolCall(entry: Extract<TranscriptEntry, { kind: "tool_call" }>): HydratedToolCall {
  return {
    id: entry._id,
    messageId: entry.messageId,
    hidden: entry.hidden,
    kind: "tool",
    toolKind: entry.tool.toolKind,
    toolName: entry.tool.toolName,
    toolId: entry.tool.toolId,
    input: entry.tool.input as HydratedToolCall["input"],
    timestamp: createTimestamp(entry.createdAt),
  } as HydratedToolCall
}

function getStructuredToolResultFromDebug(entry: Extract<TranscriptEntry, { kind: "tool_result" }>): unknown {
  if (!entry.debugRaw) return undefined

  try {
    const parsed = JSON.parse(entry.debugRaw) as { tool_use_result?: unknown }
    return parsed.tool_use_result
  } catch {
    return undefined
  }
}

interface TranscriptProcessingCache {
  entries: WeakMap<TranscriptEntry, HydratedTranscriptMessage>
  tools: WeakMap<TranscriptEntry, WeakMap<TranscriptEntry, HydratedToolCall>>
}

/** Cache lifetime follows entry objects; replacing an entry invalidates its result. */
export function createTranscriptProcessor() {
  const cache: TranscriptProcessingCache = { entries: new WeakMap(), tools: new WeakMap() }
  return (entries: TranscriptEntry[]) => processTranscriptMessages(entries, cache)
}

export function processTranscriptMessages(entries: TranscriptEntry[], cache?: TranscriptProcessingCache): HydratedTranscriptMessage[] {
  const pendingToolCalls = new Map<string, { hydrated: HydratedToolCall; normalized: NormalizedToolCall; entry: TranscriptEntry; index: number }>()
  const messages: HydratedTranscriptMessage[] = []
  let interruptedSinceResult = false

  for (const entry of entries) {
    if (entry.kind === "interrupted") {
      interruptedSinceResult = true
    } else if (entry.kind === "result") {
      // Older Claude runs saved the SDK's textless abort result after StillOn's
      // own interrupt marker; it is not a failure, so do not show it as one.
      const abortedTurnResult = interruptedSinceResult && entry.isError && !entry.result?.trim()
      interruptedSinceResult = false
      if (abortedTurnResult) continue
    }

    // Join adjacent streamed chunks without mutating a cached earlier snapshot.
    if (entry.kind === "assistant_text" && entry.messageId?.startsWith("acp:")) {
      const previous = messages.at(-1)
      if (previous?.kind === "assistant_text" && previous.messageId === entry.messageId) {
        messages[messages.length - 1] = { ...previous, text: previous.text + entry.text }
        continue
      }
    }
    const cacheable = entry.kind !== "tool_call" && entry.kind !== "tool_result"
    const cached = cacheable ? cache?.entries.get(entry) : undefined
    if (cached) { messages.push(cached); continue }
    const messageCount = messages.length
    switch (entry.kind) {
      case "user_prompt":
        messages.push({
          ...createBaseMessage(entry),
          kind: "user_prompt",
          content: entry.content,
          attachments: entry.attachments ?? [],
          steered: entry.steered,
          ...(entry.sharedAgentTask === true ? { sharedAgentTask: true as const } : {}),
          scheduleSource: entry.scheduleSource,
        })
        break
      case "system_init":
        messages.push({
          ...createBaseMessage(entry),
          kind: "system_init",
          provider: entry.provider,
          model: entry.model,
          tools: entry.tools,
          agents: entry.agents,
          slashCommands: entry.slashCommands,
          mcpServers: entry.mcpServers,
          debugRaw: entry.debugRaw,
        })
        break
      case "account_info":
        messages.push({
          ...createBaseMessage(entry),
          kind: "account_info",
          accountInfo: entry.accountInfo,
        })
        break
      case "assistant_text":
        messages.push({
          ...createBaseMessage(entry),
          kind: "assistant_text",
          text: entry.text,
          ...(entry.finalAnswer ? { finalAnswer: true } : {}),
          ...(entry.asyncQuestion ? { asyncQuestion: entry.asyncQuestion } : {}),
        })
        break
      case "tool_call": {
        const toolCall = hydrateToolCall(entry)
        pendingToolCalls.set(entry.tool.toolId, { hydrated: toolCall, normalized: entry.tool, entry, index: messages.length })
        messages.push(toolCall)
        break
      }
      case "tool_summary":
        messages.push({
          ...createBaseMessage(entry),
          kind: "tool_summary",
          toolId: entry.toolId,
          toolKind: entry.toolKind,
          summaryOnly: entry.summaryOnly,
          pending: entry.pending,
          incomplete: entry.incomplete,
          toolName: entry.toolName,
          isError: entry.isError,
        })
        break
      case "tool_result": {
        const pendingCall = pendingToolCalls.get(entry.toolId)
        if (pendingCall) {
          const reused = cache?.tools.get(pendingCall.entry)?.get(entry)
          if (reused) {
            pendingCall.hydrated = reused
            messages[pendingCall.index] = reused
            break
          }
          // Never mutate a hydrated result already published by an earlier pass.
          pendingCall.hydrated = { ...pendingCall.hydrated }
          const rawResult = (
            pendingCall.normalized.toolKind === "ask_user_question" ||
            pendingCall.normalized.toolKind === "exit_plan_mode"
          )
            ? getStructuredToolResultFromDebug(entry) ?? entry.content
            : entry.content

          pendingCall.hydrated.result = hydrateToolResult(pendingCall.normalized, rawResult) as never
          pendingCall.hydrated.rawResult = rawResult
          pendingCall.hydrated.isError = entry.isError
          messages[pendingCall.index] = pendingCall.hydrated
          if (cache) {
            let results = cache.tools.get(pendingCall.entry)
            if (!results) { results = new WeakMap(); cache.tools.set(pendingCall.entry, results) }
            results.set(entry, pendingCall.hydrated)
          }
        }
        break
      }
      case "result":
        messages.push({
          ...createBaseMessage(entry),
          kind: "result",
          success: !entry.isError,
          cancelled: entry.subtype === "cancelled",
          result: entry.result,
          durationMs: entry.durationMs,
          costUsd: entry.costUsd,
        })
        break
      case "status":
        if (entry.activityKey === "codex-goal") continue
        messages.push({
          ...createBaseMessage(entry),
          kind: "status",
          status: entry.status,
          activityKey: entry.activityKey,
        })
        break
      case "context_window_updated":
        messages.push({
          ...createBaseMessage(entry),
          kind: "context_window_updated",
          usage: entry.usage,
        })
        break
      case "compact_boundary":
        messages.push({
          ...createBaseMessage(entry),
          kind: "compact_boundary",
        })
        break
      case "compact_summary":
        messages.push({
          ...createBaseMessage(entry),
          kind: "compact_summary",
          summary: entry.summary,
        })
        break
      case "context_cleared":
        messages.push({
          ...createBaseMessage(entry),
          kind: "context_cleared",
        })
        break
      case "interrupted":
        messages.push({
          ...createBaseMessage(entry),
          kind: "interrupted",
        })
        break
      default:
        messages.push({
          ...createBaseMessage(entry),
          kind: "unknown",
          json: JSON.stringify(entry, null, 2),
        })
        break
    }
    if (cache && cacheable && messages.length > messageCount) cache.entries.set(entry, messages[messages.length - 1]!)
  }

  return messages
}
