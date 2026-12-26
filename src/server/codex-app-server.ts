import { PREDICTION_INSTRUCTION, readPromptPrediction } from "./codex-prompt-prediction"
import { answerMcpForm } from "./codex-elicitation"
import { scheduleMcpArgs } from "./schedule-tools"
import { ProviderStatistics, providerUsage } from "./provider-statistics"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import type { Readable, Writable } from "node:stream"
import type {
  CodexApiTransport,
  AskUserQuestionItem,
  CodexReasoningEffort,
  CodexPermissionMode,
  ContextWindowUsageSnapshot,
  ServiceTier,
  TodoItem,
  TranscriptEntry,
} from "../shared/types"
import { getCodexModelForRole } from "../shared/types"
import { APP_NAME, APP_VERSION } from "../shared/branding"
import { inheritAgentEnvironment } from "./agent-environment"
import { codexApiTransportArgs } from "./codex-api-transport"
import { getCodexCliCommand } from "./codex-cli-command"
import type { HarnessEvent, HarnessToolRequest, HarnessTurn } from "./harness-types"
import {
  type CollabAgentToolCallItem,
  type ContextCompactedNotification,
  type CodexRequestId,
  type CommandExecutionApprovalDecision,
  type CommandExecutionRequestApprovalParams,
  type CommandExecutionRequestApprovalResponse,
  type DynamicToolCallOutputContentItem,
  type DynamicToolCallResponse,
  type FileChangeApprovalDecision,
  type FileChangeRequestApprovalParams,
  type FileChangeRequestApprovalResponse,
  type InitializeParams,
  type ItemCompletedNotification,
  type ItemStartedNotification,
  type JsonRpcResponse,
  type McpToolCallItem,
  type PlanDeltaNotification,
  type ServerNotification,
  type ServerRequest,
  type ThreadItem,
  type ThreadResumeParams,
  type ThreadResumeResponse,
  type ThreadForkParams,
  type ThreadForkResponse,
  type ThreadSampleParams,
  type ThreadSampleResponse,
  type ThreadStartParams,
  type ThreadStartResponse,
  type ThreadTokenUsageUpdatedNotification,
  type ToolRequestUserInputParams,
  type ToolRequestUserInputQuestion,
  type ToolRequestUserInputResponse,
  type TurnPlanStep,
  type TurnPlanUpdatedNotification,
  type TurnCompletedNotification,
  type TurnInterruptParams,
  type TurnStartParams,
  type TurnStartResponse,
  type TurnSteerParams,
  type TurnSteerResponse,
  isJsonRpcResponse,
  isServerNotification,
  isServerRequest,
} from "./codex-app-server-protocol"
import { asyncQuestionContextFromItem } from "./async-question"
import { defaultProcessControl, hasBackgroundWorkSince, ProcessOwnership, type ProcessControl } from "./process-tree"

interface CodexAppServerProcess {
  pid?: number
  stdin: Writable
  stdout: Readable
  stderr: Readable
  killed?: boolean
  exitCode?: number | null
  signalCode?: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals | number): void
  on(event: "close", listener: (code: number | null) => void): this
  on(event: "error", listener: (error: Error) => void): this
  once(event: "close", listener: (code: number | null) => void): this
  once(event: "error", listener: (error: Error) => void): this
}

type SpawnCodexAppServer = (cwd: string, environment: NodeJS.ProcessEnv, commandArgs: string[]) => CodexAppServerProcess | Promise<CodexAppServerProcess>

interface PendingRequest<TResult> {
  method: string
  resolve: (value: TResult) => void
  reject: (error: Error) => void
}

function revokePrompts(turn: PendingTurn | null) {
  if (!turn) return
  for (const controller of turn.prompts.values()) controller.abort()
  turn.prompts.clear()
}

interface PendingTurn {
  allowPromptPrediction: boolean
  prompts: Map<CodexRequestId, AbortController>
  statistics: ProviderStatistics | null
  collectStatistics: () => boolean
  lastUsageSignature?: string
  usageBeforeStart: Array<{ notification: ThreadTokenUsageUpdatedNotification; receivedAt: number }>
  turnId: string | null
  model: string
  planMode: boolean
  queue: AsyncQueue<HarnessEvent>
  startedToolIds: Set<string>
  handledDynamicToolIds: Set<string>
  /** Provider item ids already converted to transcript entries, for replay dedup. */
  completedItemIds: Set<string>
  latestPlanExplanation: string | null
  latestPlanSteps: TurnPlanStep[]
  latestPlanText: string | null
  planTextByItemId: Map<string, string>
  todoSequence: number
  pendingWebSearchResultToolId: string | null
  resolved: boolean
  onToolRequest: (request: HarnessToolRequest) => Promise<unknown>
  onApprovalRequest?: (
    request:
      | {
          requestId: CodexRequestId
          kind: "command_execution"
          params: CommandExecutionRequestApprovalParams
        }
      | {
          requestId: CodexRequestId
          kind: "file_change"
          params: FileChangeRequestApprovalParams
        }
  ) => Promise<CommandExecutionApprovalDecision | FileChangeApprovalDecision>
}

interface PromptPrediction {
  resultId: string
  turnId: string
  response?: Promise<string | null>
  requestId?: string
}

interface SessionContext {
  prediction?: PromptPrediction
  samplingUnsupported?: boolean
  apiTransport: CodexApiTransport
  chatId: string
  cwd: string
  child: CodexAppServerProcess
  pendingRequests: Map<CodexRequestId, PendingRequest<unknown>>
  pendingTurn: PendingTurn | null
  sessionToken: string | null
  stderrLines: string[]
  closed: boolean
  /** Last time this session started work or received output (Date.now()). */
  lastActiveAt: number
  /** The launcher process has already closed. */
  exited: boolean
  /** When this server first ran a command or hook; later processes may be background work. */
  firstCommandAt: number | null
  /** The thread has a persisted rollout (resumed, or a turn started), so a later resume works. */
  resumable: boolean
}

/** Stop an idle App Server after this long; the next turn resumes its thread. */
export const CODEX_APP_SERVER_IDLE_TIMEOUT_MS = 10 * 60 * 1000
/** Keep at most this many idle App Servers warm, stopping the least recently used. */
export const CODEX_APP_SERVER_MAX_IDLE_SESSIONS = 4
/** Never reclaim a session that started or produced output this recently. */
const IDLE_RECLAIM_GRACE_MS = 30 * 1000

export interface StartCodexSessionArgs {
  applicationEnvironment?: NodeJS.ProcessEnv
  chatId: string
  cwd: string
  model: string
  serviceTier?: ServiceTier
  sessionToken: string | null
  pendingForkSessionToken?: string | null
  permissionMode?: CodexPermissionMode | "read-only"
}

export interface StartCodexTurnArgs {
  allowPromptPrediction?: boolean
  collectStatistics?: () => boolean
  chatId: string
  model: string
  effort?: CodexReasoningEffort
  serviceTier?: ServiceTier
  content: string
  planMode: boolean
  permissionMode?: CodexPermissionMode | "read-only"
  onToolRequest: (request: HarnessToolRequest) => Promise<unknown>
  onApprovalRequest?: PendingTurn["onApprovalRequest"]
}

export interface GenerateStructuredArgs {
  cwd: string
  prompt: string
  model?: string
  effort?: CodexReasoningEffort
  serviceTier?: ServiceTier
}

function timestamped<T extends Omit<TranscriptEntry, "_id" | "createdAt">>(
  entry: T,
  createdAt = Date.now()
): TranscriptEntry {
  return {
    _id: randomUUID(),
    createdAt,
    ...entry,
  } as TranscriptEntry
}

function codexSystemInitEntry(model: string): TranscriptEntry {
  return timestamped({
    kind: "system_init",
    provider: "codex",
    model,
    tools: ["Bash", "Write", "Edit", "WebSearch", "TodoWrite", "AskUserQuestion", "ExitPlanMode"],
    agents: ["spawnAgent", "sendInput", "resumeAgent", "wait", "closeAgent"],
    slashCommands: [],
    mcpServers: [],
  })
}

function parseJsonLine(line: string): unknown | null {
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function codexAppServerPermissions(mode: CodexPermissionMode | "read-only" | undefined) {
  const full = !mode || mode === "full"
  return {
    approvalPolicy: full || mode === "read-only" ? "never" as const : "on-request" as const,
    approvalsReviewer: mode === "auto" ? "auto_review" as const : "user" as const,
    sandbox: full
      ? "danger-full-access" as const
      : mode === "read-only" ? "read-only" as const : "workspace-write" as const,
    sandboxPolicy: (cwd: string): NonNullable<TurnStartParams["sandboxPolicy"]> => full
      ? { type: "dangerFullAccess" }
      : mode === "read-only"
        ? { type: "readOnly", networkAccess: false }
      : {
          type: "workspaceWrite",
          writableRoots: [cwd],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
  }
}

const MULTI_SELECT_HINT_PATTERN = /\b(all that apply|select all|choose all|pick all|select multiple|choose multiple|pick multiple|multiple selections?|multiple choice|more than one|one or more)\b/i

function inferQuestionAllowsMultiple(question: ToolRequestUserInputQuestion): boolean {
  const combinedText = [question.header, question.question].filter(Boolean).join(" ")
  return MULTI_SELECT_HINT_PATTERN.test(combinedText)
}

function toAskUserQuestionItems(params: ToolRequestUserInputParams): AskUserQuestionItem[] {
  return params.questions.map((question) => ({
    id: question.id,
    question: question.question,
    header: question.header || undefined,
    options: question.options?.map((option) => ({
      label: option.label,
      description: option.description ?? undefined,
    })),
    multiSelect: inferQuestionAllowsMultiple(question),
  }))
}

function toToolRequestUserInputResponse(raw: unknown, questions: ToolRequestUserInputParams["questions"]): ToolRequestUserInputResponse {
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const answersValue = record.answers
  const value = answersValue && typeof answersValue === "object" && !Array.isArray(answersValue)
    ? answersValue as Record<string, unknown>
    : record
  const answers = Object.fromEntries(
    questions.map((question) => {
      const rawAnswer = value[question.id] ?? value[question.question]
      if (Array.isArray(rawAnswer)) {
        return [question.id, { answers: rawAnswer.map((entry) => String(entry)) }]
      }
      if (typeof rawAnswer === "string") {
        return [question.id, { answers: [rawAnswer] }]
      }
      if (rawAnswer && typeof rawAnswer === "object" && Array.isArray((rawAnswer as { answers?: unknown }).answers)) {
        return [question.id, { answers: ((rawAnswer as { answers: unknown[] }).answers).map((entry) => String(entry)) }]
      }
      return [question.id, { answers: [] }]
    })
  )
  return { answers }
}

function contentFromMcpResult(item: McpToolCallItem): unknown {
  if (item.error?.message) {
    return { error: item.error.message }
  }
  return item.result?.structuredContent ?? item.result?.content ?? null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function normalizeCodexTokenUsage(
  notification: ThreadTokenUsageUpdatedNotification,
): ContextWindowUsageSnapshot | null {
  const usage = notification.tokenUsage
  const totalUsage = usage.total_token_usage ?? usage.total
  const lastUsage = usage.last_token_usage ?? usage.last

  const totalProcessedTokens = asNumber(totalUsage?.total_tokens) ?? asNumber(totalUsage?.totalTokens)
  const usedTokens = asNumber(lastUsage?.total_tokens) ?? asNumber(lastUsage?.totalTokens) ?? totalProcessedTokens
  if (usedTokens === undefined || usedTokens <= 0) {
    return null
  }

  const inputTokens = asNumber(lastUsage?.input_tokens) ?? asNumber(lastUsage?.inputTokens)
  const cachedInputTokens = asNumber(lastUsage?.cached_input_tokens) ?? asNumber(lastUsage?.cachedInputTokens)
  const outputTokens = asNumber(lastUsage?.output_tokens) ?? asNumber(lastUsage?.outputTokens)
  const reasoningOutputTokens =
    asNumber(lastUsage?.reasoning_output_tokens) ?? asNumber(lastUsage?.reasoningOutputTokens)
  const maxTokens = asNumber(usage.model_context_window) ?? asNumber(usage.modelContextWindow)

  return {
    usedTokens,
    ...(totalProcessedTokens !== undefined && totalProcessedTokens > usedTokens ? { totalProcessedTokens } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    ...(inputTokens !== undefined ? { lastInputTokens: inputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { lastCachedInputTokens: cachedInputTokens } : {}),
    ...(outputTokens !== undefined ? { lastOutputTokens: outputTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { lastReasoningOutputTokens: reasoningOutputTokens } : {}),
    lastUsedTokens: usedTokens,
    compactsAutomatically: true,
  }
}

function todoStatus(status: TurnPlanStep["status"]): TodoItem["status"] {
  if (status === "completed") return "completed"
  if (status === "inProgress") return "in_progress"
  return "pending"
}

function planStepsToTodos(steps: TurnPlanStep[]): TodoItem[] {
  return steps.map((step) => ({
    content: step.step,
    status: todoStatus(step.status),
    activeForm: step.step,
  }))
}

function renderPlanMarkdownFromSteps(steps: TurnPlanStep[]): string {
  return steps.map((step) => {
    const checkbox = step.status === "completed" ? "[x]" : "[ ]"
    return `- ${checkbox} ${step.step}`
  }).join("\n")
}

function dynamicContentToText(contentItems: DynamicToolCallOutputContentItem[] | null | undefined): string {
  if (!contentItems?.length) return ""
  return contentItems
    .map((item) => item.type === "inputText" ? item.text ?? "" : item.imageUrl ?? "")
    .filter(Boolean)
    .join("\n")
}

function dynamicToolPayload(value: Record<string, unknown> | unknown[] | string | number | boolean | null | undefined): Record<string, unknown> {
  const record = asRecord(value)
  if (record) return record
  return { value }
}

function webSearchQuery(item: Extract<ThreadItem, { type: "webSearch" }>): string {
  return item.query || item.action?.query || item.action?.queries?.find((query) => typeof query === "string") || ""
}

function genericDynamicToolCall(toolId: string, toolName: string, input: Record<string, unknown>): TranscriptEntry {
  return timestamped({
    kind: "tool_call",
    tool: {
      kind: "tool",
      toolKind: "unknown_tool",
      toolName,
      toolId,
      input: {
        payload: input,
      },
      rawInput: input,
    },
  })
}

function collabToolCall(item: CollabAgentToolCallItem): TranscriptEntry {
  return timestamped({
    kind: "tool_call",
    tool: {
      kind: "tool",
      toolKind: "subagent_task",
      toolName: "Task",
      toolId: item.id,
      input: {
        subagentType: item.tool,
      },
      rawInput: item as unknown as Record<string, unknown>,
    },
  })
}

function todoToolCall(toolId: string, steps: TurnPlanStep[]): TranscriptEntry {
  return timestamped({
    kind: "tool_call",
    tool: {
      kind: "tool",
      toolKind: "todo_write",
      toolName: "TodoWrite",
      toolId,
      input: {
        todos: planStepsToTodos(steps),
      },
      rawInput: {
        plan: steps,
      },
    },
  })
}

function fileChangeKind(
  kind: "add" | "delete" | "update" | { type: "add" | "delete" | "update"; move_path?: string | null }
): { type: "add" | "delete" | "update"; movePath?: string | null } {
  if (typeof kind === "string") {
    return { type: kind }
  }
  return {
    type: kind.type,
    movePath: kind.move_path ?? null,
  }
}

function fileChangeToolId(itemId: string, index: number, totalChanges: number): string {
  if (totalChanges === 1) {
    return itemId
  }
  return `${itemId}:change:${index}`
}

function fileChangePayload(
  item: Extract<ThreadItem, { type: "fileChange" }>,
  change: Extract<ThreadItem, { type: "fileChange" }>["changes"][number]
): Record<string, unknown> {
  return {
    ...item,
    changes: [change],
  } as unknown as Record<string, unknown>
}

function parseUnifiedDiff(diff: string): { oldString: string; newString: string } {
  const oldLines: string[] = []
  const newLines: string[] = []

  for (const line of diff.split(/\r?\n/)) {
    if (!line) continue
    if (line.startsWith("@@") || line.startsWith("---") || line.startsWith("+++")) continue
    if (line === "\\ No newline at end of file") continue

    const prefix = line[0]
    const content = line.slice(1)

    if (prefix === " ") {
      oldLines.push(content)
      newLines.push(content)
      continue
    }
    if (prefix === "-") {
      oldLines.push(content)
      continue
    }
    if (prefix === "+") {
      newLines.push(content)
    }
  }

  return {
    oldString: oldLines.join("\n"),
    newString: newLines.join("\n"),
  }
}

function isUnifiedDiff(diff: string) {
  return diff.includes("@@")
    || diff.startsWith("---")
    || diff.startsWith("+++")
    || diff.split(/\r?\n/).some((line) => (
      line.startsWith("+")
      || line.startsWith("-")
      || line.startsWith(" ")
      || line === "\\ No newline at end of file"
    ))
}

function fileChangeToToolCalls(item: Extract<ThreadItem, { type: "fileChange" }>): TranscriptEntry[] {
  return item.changes.map((change, index) => {
    const payload = fileChangePayload(item, change)
    const toolId = fileChangeToolId(item.id, index, item.changes.length)
    const normalizedKind = fileChangeKind(change.kind)

    if (normalizedKind.movePath) {
      return timestamped({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "unknown_tool",
          toolName: "FileChange",
          toolId,
          input: {
            payload,
          },
          rawInput: payload,
        },
      })
    }

    if (typeof change.diff === "string") {
      const diffIsUnified = isUnifiedDiff(change.diff)
      const { oldString, newString } = diffIsUnified
        ? parseUnifiedDiff(change.diff)
        : { oldString: change.diff, newString: change.diff }

      if (normalizedKind.type === "add") {
        return timestamped({
          kind: "tool_call",
          tool: {
            kind: "tool",
            toolKind: "write_file",
            toolName: "Write",
            toolId,
            input: {
              filePath: change.path,
              content: newString,
            },
            rawInput: payload,
          },
        })
      }

      if (normalizedKind.type === "update") {
        if (!diffIsUnified) {
          return timestamped({
            kind: "tool_call",
            tool: {
              kind: "tool",
              toolKind: "unknown_tool",
              toolName: "FileChange",
              toolId,
              input: {
                payload,
              },
              rawInput: payload,
            },
          })
        }

        return timestamped({
          kind: "tool_call",
          tool: {
            kind: "tool",
            toolKind: "edit_file",
            toolName: "Edit",
            toolId,
            input: {
              filePath: change.path,
              oldString,
              newString,
            },
            rawInput: payload,
          },
        })
      }

      if (normalizedKind.type === "delete") {
        return timestamped({
          kind: "tool_call",
          tool: {
            kind: "tool",
            toolKind: "delete_file",
            toolName: "Delete",
            toolId,
            input: {
              filePath: change.path,
              content: oldString,
            },
            rawInput: payload,
          },
        })
      }
    }

    return timestamped({
      kind: "tool_call",
      tool: {
        kind: "tool",
        toolKind: "unknown_tool",
        toolName: "FileChange",
        toolId,
        input: {
          payload,
        },
        rawInput: payload,
      },
    })
  })
}

function fileChangeToToolResults(item: Extract<ThreadItem, { type: "fileChange" }>): TranscriptEntry[] {
  return item.changes.map((change, index) => timestamped({
    kind: "tool_result",
    toolId: fileChangeToolId(item.id, index, item.changes.length),
    content: fileChangePayload(item, change),
    isError: item.status === "failed" || item.status === "declined",
  }))
}

function itemToToolCalls(item: ThreadItem): TranscriptEntry[] {
  switch (item.type) {
    case "dynamicToolCall":
      return [genericDynamicToolCall(item.id, item.tool, dynamicToolPayload(item.arguments))]
    case "collabAgentToolCall":
      return [collabToolCall(item)]
    case "commandExecution":
      return [timestamped({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "bash",
          toolName: "Bash",
          toolId: item.id,
          input: {
            command: item.command,
          },
          rawInput: item,
        },
      })]
    case "webSearch":
      return [timestamped({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "web_search",
          toolName: "WebSearch",
          toolId: item.id,
          input: {
            query: webSearchQuery(item),
          },
          rawInput: item,
        },
      })]
    case "mcpToolCall":
      return [timestamped({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "mcp_generic",
          toolName: `mcp__${item.server}__${item.tool}`,
          toolId: item.id,
          input: {
            server: item.server,
            tool: item.tool,
            payload: item.arguments ?? {},
          },
          rawInput: item.arguments ?? {},
        },
      })]
    case "fileChange":
      return fileChangeToToolCalls(item)
    case "plan":
      return []
    case "error":
      return [timestamped({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "unknown_tool",
          toolName: "Error",
          toolId: item.id,
          input: {
            payload: item as unknown as Record<string, unknown>,
          },
          rawInput: item as unknown as Record<string, unknown>,
        },
      })]
    default:
      return []
  }
}

function itemToToolResults(item: ThreadItem): TranscriptEntry[] {
  switch (item.type) {
    case "dynamicToolCall":
      return [timestamped({
        kind: "tool_result",
        toolId: item.id,
        content: dynamicContentToText(item.contentItems) || item,
        isError: item.status === "failed" || item.success === false,
      })]
    case "collabAgentToolCall":
      return [timestamped({
        kind: "tool_result",
        toolId: item.id,
        content: item,
        isError: item.status === "failed",
      })]
    case "commandExecution":
      return [timestamped({
        kind: "tool_result",
        toolId: item.id,
        content: item.aggregatedOutput ?? item,
        isError: (typeof item.exitCode === "number" && item.exitCode !== 0) || item.status === "failed" || item.status === "declined",
      })]
    case "webSearch":
      return [timestamped({
        kind: "tool_result",
        toolId: item.id,
        content: item,
      })]
    case "mcpToolCall":
      return [timestamped({
        kind: "tool_result",
        toolId: item.id,
        content: contentFromMcpResult(item),
        isError: item.status === "failed",
      })]
    case "fileChange":
      return fileChangeToToolResults(item)
    case "plan":
      return []
    case "error":
      return [timestamped({
        kind: "tool_result",
        toolId: item.id,
        content: item.message,
        isError: true,
      })]
    default:
      return []
  }
}

class AsyncQueue<T> implements AsyncIterable<T> {
  private values: T[] = []
  private resolvers: Array<(value: IteratorResult<T>) => void> = []
  private done = false

  push(value: T) {
    if (this.done) return
    const resolver = this.resolvers.shift()
    if (resolver) {
      resolver({ value, done: false })
      return
    }
    this.values.push(value)
  }

  finish() {
    if (this.done) return
    this.done = true
    while (this.resolvers.length > 0) {
      const resolver = this.resolvers.shift()
      resolver?.({ value: undefined as T, done: true })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.values.length > 0) {
          return Promise.resolve({ value: this.values.shift() as T, done: false })
        }
        if (this.done) {
          return Promise.resolve({ value: undefined as T, done: true })
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.resolvers.push(resolve)
        })
      },
    }
  }
}

/** Notifications after which the server may own processes started for the user. */
function startsProcesses(message: unknown) {
  if (!message || typeof message !== "object" || "id" in message) return false
  const { method, params } = message as { method?: unknown; params?: { item?: { type?: unknown } } }
  if (method === "hook/started") return true
  return method === "item/started" && params?.item?.type === "commandExecution"
}

export class CodexAppServerManager {
  private readonly sessions = new Map<string, SessionContext>()
  private readonly spawnProcess: SpawnCodexAppServer
  private readonly getEnvironment: () => NodeJS.ProcessEnv
  private readonly getApiTransport: () => CodexApiTransport
  private readonly processControl?: ProcessControl
  private readonly idleTimeoutMs: number
  private readonly maxIdleSessions: number
  private reclaimTimer: ReturnType<typeof setInterval> | null = null
  private reclaiming = false
  /** Servers still shutting down, so a new server never resumes a thread they hold. */
  private readonly stopping = new Map<string, Promise<void>>()

  constructor(args: {
    spawnProcess?: SpawnCodexAppServer
    getEnvironment?: () => NodeJS.ProcessEnv
    getApiTransport?: () => CodexApiTransport
    processControl?: ProcessControl
    /** 0 disables idle reclamation. */
    idleTimeoutMs?: number
    maxIdleSessions?: number
  } = {}) {
    this.idleTimeoutMs = args.idleTimeoutMs ?? CODEX_APP_SERVER_IDLE_TIMEOUT_MS
    this.maxIdleSessions = Math.max(1, args.maxIdleSessions ?? CODEX_APP_SERVER_MAX_IDLE_SESSIONS)
    this.getEnvironment = args.getEnvironment ?? (() => inheritAgentEnvironment())
    this.getApiTransport = args.getApiTransport ?? (() => "auto")
    this.processControl = args.processControl
    this.spawnProcess = args.spawnProcess ?? (async (cwd, environment, commandArgs) =>
      spawn(await getCodexCliCommand(process.platform, environment), commandArgs, {
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: environment,
      }) as unknown as CodexAppServerProcess)
  }

  async startSession(args: StartCodexSessionArgs) {
    const existing = this.sessions.get(args.chatId)
    const apiTransport = this.getApiTransport()
    if (existing?.pendingTurn && existing.apiTransport !== apiTransport) {
      throw new Error("Wait for the current Codex turn to finish before changing its connection.")
    }
    if (existing && !existing.closed && existing.cwd === args.cwd && existing.apiTransport === apiTransport
      && existing.sessionToken === args.sessionToken && !args.pendingForkSessionToken) {
      existing.lastActiveAt = Date.now()
      return
    }

    if (existing) {
      // Let the previous server release its thread before another one resumes it.
      await this.stopSession(args.chatId)
    }
    await this.stopping.get(args.chatId)

    const environment = { ...this.getEnvironment(), ...args.applicationEnvironment }
    const child = await this.spawnProcess(args.cwd, environment, ["app-server", ...codexApiTransportArgs(apiTransport, environment), ...scheduleMcpArgs(environment)])
    const context: SessionContext = {
      apiTransport,
      chatId: args.chatId,
      cwd: args.cwd,
      child,
      pendingRequests: new Map(),
      pendingTurn: null,
      sessionToken: null,
      stderrLines: [],
      closed: false,
      lastActiveAt: Date.now(),
      exited: false,
      firstCommandAt: null,
      resumable: false,
    }
    this.sessions.set(args.chatId, context)
    this.attachListeners(context)
    this.scheduleReclaim()

    try {
      await this.sendRequest(context, "initialize", {
        clientInfo: {
          name: "stillon",
          title: APP_NAME,
          version: APP_VERSION,
        },
        capabilities: {
          experimentalApi: true,
        },
      } satisfies InitializeParams)
      this.writeMessage(context, {
        method: "initialized",
      })

      const permissions = codexAppServerPermissions(args.permissionMode)
      const threadParams = {
        model: args.model,
        cwd: args.cwd,
        serviceTier: args.serviceTier,
        approvalPolicy: permissions.approvalPolicy,
        approvalsReviewer: permissions.approvalsReviewer,
        sandbox: permissions.sandbox,
        experimentalRawEvents: false,
        persistExtendedHistory: false,
      } satisfies ThreadStartParams

      let response: ThreadStartResponse | ThreadResumeResponse | ThreadForkResponse
      if (args.pendingForkSessionToken) {
        response = await this.sendRequest<ThreadForkResponse>(context, "thread/fork", {
          threadId: args.pendingForkSessionToken,
          model: args.model,
          cwd: args.cwd,
          serviceTier: args.serviceTier,
          approvalPolicy: permissions.approvalPolicy,
          approvalsReviewer: permissions.approvalsReviewer,
          sandbox: permissions.sandbox,
          persistExtendedHistory: false,
        } satisfies ThreadForkParams)
      } else if (args.sessionToken) {
        context.resumable = true
        response = await this.sendRequest<ThreadResumeResponse>(context, "thread/resume", {
          threadId: args.sessionToken,
          model: args.model,
          cwd: args.cwd,
          serviceTier: args.serviceTier,
          approvalPolicy: permissions.approvalPolicy,
          approvalsReviewer: permissions.approvalsReviewer,
          sandbox: permissions.sandbox,
          persistExtendedHistory: false,
        } satisfies ThreadResumeParams)
      } else {
        response = await this.sendRequest<ThreadStartResponse>(context, "thread/start", threadParams)
      }

      context.sessionToken = response.thread.id
      return context.sessionToken
    } catch (error) {
      void this.stopSession(args.chatId)
      throw error
    }
  }

  async startTurn(args: StartCodexTurnArgs): Promise<HarnessTurn> {
    const context = this.requireSession(args.chatId)
    if (context.pendingTurn) {
      throw new Error("Codex turn is already running")
    }
    this.clearPrediction(context)
    context.lastActiveAt = Date.now()

    const queue = new AsyncQueue<HarnessEvent>()
    if (context.sessionToken) {
      queue.push({ type: "session_token", sessionToken: context.sessionToken })
    }
    queue.push({ type: "transcript", entry: codexSystemInitEntry(args.model) })

    const pendingTurn: PendingTurn = {
      allowPromptPrediction: args.allowPromptPrediction === true,
      prompts: new Map(),
      statistics: args.collectStatistics?.() ? new ProviderStatistics(event => queue.push(event)) : null,
      collectStatistics: args.collectStatistics ?? (() => false),
      usageBeforeStart: [],
      turnId: null,
      model: args.model,
      planMode: args.planMode,
      queue,
      startedToolIds: new Set(),
      handledDynamicToolIds: new Set(),
      completedItemIds: new Set(),
      latestPlanExplanation: null,
      latestPlanSteps: [],
      latestPlanText: null,
      planTextByItemId: new Map(),
      todoSequence: 0,
      pendingWebSearchResultToolId: null,
      resolved: false,
      onToolRequest: args.onToolRequest,
      onApprovalRequest: args.onApprovalRequest,
    }
    context.pendingTurn = pendingTurn
    pendingTurn.statistics?.start()

    const permissions = codexAppServerPermissions(args.permissionMode)
    try {
      const response = await this.sendRequest<TurnStartResponse>(context, "turn/start", {
        threadId: context.sessionToken ?? "",
        input: [
          {
            type: "text",
            text: args.content,
            text_elements: [],
          },
        ],
        approvalPolicy: permissions.approvalPolicy,
        approvalsReviewer: permissions.approvalsReviewer,
        sandboxPolicy: permissions.sandboxPolicy(context.cwd),
        model: args.model,
        effort: args.effort,
        serviceTier: args.serviceTier,
        collaborationMode: {
          mode: args.planMode ? "plan" : "default",
          settings: {
            model: args.model,
            reasoning_effort: args.effort ?? null,
            developer_instructions: null,
          },
        },
      } satisfies TurnStartParams)
      context.resumable = true
      if (context.pendingTurn) {
        context.pendingTurn.turnId = response.turn.id
      } else {
        pendingTurn.turnId = response.turn.id
      }
      for (const usage of pendingTurn.usageBeforeStart.splice(0)) {
        if (usage.notification.turnId === response.turn.id) this.handleTokenUsageUpdated(pendingTurn, usage.notification, usage.receivedAt)
      }
    } catch (error) {
      revokePrompts(context.pendingTurn)
      context.pendingTurn = null
      queue.finish()
      throw error
    }

    return {
      provider: "codex",
      stream: queue,
      interrupt: async () => {
        const pendingTurn = context.pendingTurn
        if (!pendingTurn) return

        revokePrompts(context.pendingTurn)
        context.pendingTurn = null
        pendingTurn.resolved = true
        pendingTurn.queue.finish()

        if (!pendingTurn.turnId || !context.sessionToken) return

        await this.sendRequest(context, "turn/interrupt", {
          threadId: context.sessionToken,
          turnId: pendingTurn.turnId,
        } satisfies TurnInterruptParams)
      },
      close: () => {},
    }
  }

  async predictPrompt(chatId: string, resultId: string): Promise<string | null> {
    const context = this.sessions.get(chatId)
    const source = context?.prediction
    if (!context?.sessionToken || !source || source.resultId !== resultId || context.pendingTurn
      || context.closed || context.samplingUnsupported) return null

    // Share both in-flight and settled results across tabs and Connect.
    // A miss, timeout or rejection consumes the one attempt for this turn.
    source.response ??= this.samplePrompt(context, source)
    const text = await source.response
    return context.prediction === source && !context.closed ? text : null
  }

  private async samplePrompt(context: SessionContext, source: PromptPrediction) {
    const requestId = randomUUID()
    source.requestId = requestId
    const timeout = setTimeout(() => {
      if (context.prediction === source) this.clearPrediction(context)
    }, 25_000)
    try {
      const result = await this.sendRequest<ThreadSampleResponse>(context, "thread/sample", {
        threadId: context.sessionToken!,
        expectedTurnId: source.turnId,
        prompt: PREDICTION_INSTRUCTION,
        effort: "low",
        disableMcp: true,
        interruptOnCancel: true,
      } satisfies ThreadSampleParams, requestId)
      return result?.sourceTurnId === source.turnId ? readPromptPrediction(result.text) : null
    } catch {
      return null
    } finally {
      clearTimeout(timeout)
      source.requestId = undefined
    }
  }

  clearPromptPredictions() {
    for (const context of this.sessions.values()) {
      if (context.pendingTurn) context.pendingTurn.allowPromptPrediction = false
      this.clearPrediction(context)
    }
  }

  private clearPrediction(context: SessionContext) {
    const requestId = context.prediction?.requestId
    context.prediction = undefined
    if (!requestId) return
    const pending = context.pendingRequests.get(requestId)
    if (!pending) return
    context.pendingRequests.delete(requestId)
    pending.reject(new Error("Composer prediction cancelled"))
    // Never wait for the cancel acknowledgement or let it block idle reclaim.
    if (!context.closed && !context.child.stdin.destroyed && context.child.stdin.writable) {
      try {
        this.writeMessage(context, { id: randomUUID(), method: "thread/sample/cancel", params: { requestId } })
      } catch { /* The server is already closing. */ }
    }
  }

  /** The app-server exposes a non-interrupting `turn/steer` RPC. */
  readonly supportsNativeSteer = true

  /** Provider turn id currently running for this chat, or null when idle. */
  getActiveTurnId(chatId: string): string | null {
    const context = this.sessions.get(chatId)
    const pendingTurn = context?.pendingTurn
    if (!pendingTurn || pendingTurn.resolved) return null
    return pendingTurn.turnId
  }

  /**
   * Append input to the active turn without starting a new one. The caller must
   * pass the expected turn id; the provider rejects the request when the active
   * turn differs, and no `turn/started` is emitted on success.
   */
  async steerTurn(args: {
    chatId: string
    expectedTurnId: string
    content: string
    clientUserMessageId?: string | null
  }): Promise<TurnSteerResponse> {
    const context = this.requireSession(args.chatId)
    const threadId = context.sessionToken
    if (!threadId) {
      throw new Error("Codex session not started")
    }
    return await this.sendRequest<TurnSteerResponse>(context, "turn/steer", {
      threadId,
      expectedTurnId: args.expectedTurnId,
      clientUserMessageId: args.clientUserMessageId ?? null,
      input: [
        {
          type: "text",
          text: args.content,
          text_elements: [],
        },
      ],
    } satisfies TurnSteerParams)
  }

  async generateStructured(args: GenerateStructuredArgs): Promise<string | null> {
    const chatId = `quick-${randomUUID()}`
    let turn: HarnessTurn | null = null
    let assistantText = ""
    let resultText = ""

    try {
      await this.startSession({
        chatId,
        cwd: args.cwd,
        model: args.model ?? getCodexModelForRole("conversation"),
        serviceTier: args.serviceTier ?? "fast",
        sessionToken: null,
      })

      turn = await this.startTurn({
        chatId,
        model: args.model ?? getCodexModelForRole("conversation"),
        effort: args.effort,
        serviceTier: args.serviceTier ?? "fast",
        content: args.prompt,
        planMode: false,
        onToolRequest: async () => ({}),
      })

      for await (const event of turn.stream) {
        if (event.type !== "transcript" || !event.entry) continue
        if (event.entry.kind === "assistant_text") {
          assistantText += assistantText ? `\n${event.entry.text}` : event.entry.text
        }
        if (event.entry.kind === "result" && !event.entry.isError && event.entry.result.trim()) {
          resultText = event.entry.result
        }
      }

      const candidate = assistantText.trim() || resultText.trim()
      return candidate || null
    } finally {
      turn?.close()
      void this.stopSession(chatId)
    }
  }

  /**
   * Detach a chat's App Server and stop it. The npm launcher and its native
   * Codex process are both stopped; background tools are left alone.
   */
  async stopSession(chatId: string) {
    const context = this.sessions.get(chatId)
    if (!context) return
    this.clearPrediction(context)
    context.closed = true
    context.pendingTurn?.queue.finish()
    this.sessions.delete(chatId)
    if (this.sessions.size === 0) this.cancelReclaim()
    const stopped = this.terminateContext(context).catch((error) => {
      console.warn("[stillon] Codex App Server did not stop cleanly:", error instanceof Error ? error.message : error)
    })
    const previous = this.stopping.get(chatId)
    const pending = Promise.all([previous, stopped]).then(() => {
      if (this.stopping.get(chatId) === pending) this.stopping.delete(chatId)
    })
    this.stopping.set(chatId, pending)
    await pending
  }

  private isIdle(context: SessionContext) {
    return !context.closed && context.resumable && !context.pendingTurn && context.pendingRequests.size === 0
  }

  private scheduleReclaim() {
    if (this.reclaimTimer || this.idleTimeoutMs <= 0) return
    this.reclaimTimer = setInterval(() => { void this.reclaimIdleSessions() }, Math.min(60_000, this.idleTimeoutMs))
    this.reclaimTimer.unref?.()
  }

  private cancelReclaim() {
    if (!this.reclaimTimer) return
    clearInterval(this.reclaimTimer)
    this.reclaimTimer = null
  }

  /**
   * Stop App Servers idle longer than the timeout, and the least recently used
   * idle ones beyond the warm limit. A session with a running turn, a pending
   * request, an unpersisted thread or a live process started by a command or
   * hook (background terminal, dev server) is kept. MCP servers started with
   * the session are not background work. The next turn starts a new server and
   * resumes the same thread.
   */
  async reclaimIdleSessions(now = Date.now()) {
    if (this.reclaiming || this.idleTimeoutMs <= 0) return
    this.reclaiming = true
    try {
      for (const [chatId, context] of this.sessions) {
        // The process already exited; only its bookkeeping remains.
        if (context.closed) this.sessions.delete(chatId)
      }
      const idle = [...this.sessions.values()]
        .filter((context) => this.isIdle(context) && now - context.lastActiveAt >= IDLE_RECLAIM_GRACE_MS)
        .sort((a, b) => a.lastActiveAt - b.lastActiveAt)
      const overflow = Math.max(0, idle.length - this.maxIdleSessions)
      const candidates = idle.filter((context, index) => index < overflow || now - context.lastActiveAt >= this.idleTimeoutMs)
      if (candidates.length === 0) return
      let processes: Awaited<ReturnType<ProcessControl["listProcesses"]>>
      try {
        processes = await (this.processControl ?? defaultProcessControl).listProcesses()
      } catch {
        return // Without a process table, background work cannot be ruled out.
      }
      for (const context of candidates) {
        const lastActiveAt = context.lastActiveAt
        if (this.sessions.get(context.chatId) !== context || !this.isIdle(context) || context.lastActiveAt !== lastActiveAt) continue
        // MCP servers start with the session and are restarted on resume. Only
        // processes started by a command or hook can be a user's background work.
        if (context.firstCommandAt !== null && typeof context.child.pid === "number"
          && hasBackgroundWorkSince(context.child.pid, processes, context.firstCommandAt)) continue
        await this.stopSession(context.chatId)
      }
    } finally {
      this.reclaiming = false
      if (this.sessions.size === 0) this.cancelReclaim()
    }
  }

  private async terminateContext(context: SessionContext) {
    if (context.exited || context.child.exitCode != null || context.child.signalCode != null) return
    if (typeof context.child.pid === "number") {
      // npm shims can own a separate native Codex process. Reuse the exec
      // transport's identity-checked shutdown instead of killing only its
      // launcher. Background tools are outside the writer scope.
      await new ProcessOwnership(context.child.pid, this.processControl).terminate({
        scope: "writer", rootAlive: () => context.child.exitCode == null && context.child.signalCode == null,
        graceMs: 2000, killTimeoutMs: 3000,
      })
      return
    }
    const exit = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Codex App Server did not exit.")), 10_000)
      context.child.once("close", () => { clearTimeout(timeout); resolve() })
    })
    try {
      context.child.kill("SIGKILL")
    } catch {
      return
    }
    await exit
  }

  async stopAll() {
    // Detach this exact generation synchronously; a later session must never
    // be stopped by an older asynchronous cleanup using the same chat id.
    const contexts = [...this.sessions.values()]
    this.sessions.clear()
    this.cancelReclaim()
    for (const context of contexts) {
      this.clearPrediction(context)
      context.closed = true
      context.pendingTurn?.queue.finish()
    }
    await Promise.all(contexts.map(context => this.terminateContext(context)))
  }

  private requireSession(chatId: string) {
    const context = this.sessions.get(chatId)
    if (!context || context.closed) {
      throw new Error("Codex session not started")
    }
    return context
  }

  private attachListeners(context: SessionContext) {
    const lines = createInterface({ input: context.child.stdout })
    void (async () => {
      for await (const line of lines) {
        // Idle servers can still send status notifications; only turn output counts.
        if (context.pendingTurn) context.lastActiveAt = Date.now()
        const parsed = parseJsonLine(line)
        if (!parsed) continue

        if (isJsonRpcResponse(parsed)) {
          this.handleResponse(context, parsed)
          continue
        }

        const frame = asRecord(parsed)
        if (frame && typeof frame.method === "string" && (typeof frame.id === "string" || typeof frame.id === "number")) {
          if (!isServerRequest(parsed)) {
            this.writeMessage(context, { id: frame.id, error: { code: -32601, message: "Unsupported server request" } })
            continue
          }
          const prompts = context.pendingTurn?.prompts
          if (prompts?.has(parsed.id)) continue
          const controller = new AbortController()
          prompts?.set(parsed.id, controller)
          const reply = (message: Record<string, unknown>) => {
            if (!context.closed && !controller.signal.aborted) this.writeMessage(context, message)
          }
          void this.handleServerRequest(context, parsed, controller.signal, reply)
            .catch(() => reply({ id: parsed.id, error: { code: -32603, message: "Could not handle server request" } }))
            .finally(() => {
              if (prompts?.get(parsed.id) === controller) prompts.delete(parsed.id)
            })
          continue
        }

        if (context.firstCommandAt === null && startsProcesses(parsed)) context.firstCommandAt = Date.now()

        if (isServerNotification(parsed)) {
          void this.handleNotification(context, parsed)
        }
      }
    })()

    const stderr = createInterface({ input: context.child.stderr })
    void (async () => {
      for await (const line of stderr) {
        if (line.trim()) {
          context.stderrLines.push(line.trim())
        }
      }
    })()

    context.child.on("error", (error) => {
      this.failContext(context, error.message)
    })

    context.child.on("close", (code) => {
      context.exited = true
      if (context.closed) return
      queueMicrotask(() => {
        if (context.closed) return
        const message = context.stderrLines.at(-1) || `Codex app-server exited with code ${code ?? 1}`
        this.failContext(context, message)
      })
    })
  }

  private handleResponse(context: SessionContext, response: JsonRpcResponse) {
    const pending = context.pendingRequests.get(response.id)
    if (!pending) return
    context.pendingRequests.delete(response.id)
    if (response.error) {
      if (pending.method === "thread/sample" && response.error.code === -32601) context.samplingUnsupported = true
      pending.reject(new Error(`${pending.method} failed: ${response.error.message ?? "Unknown error"}`))
      return
    }
    pending.resolve(response.result)
  }

  private async handleServerRequest(context: SessionContext, request: ServerRequest, signal: AbortSignal, reply: (message: Record<string, unknown>) => void) {
    const pendingTurn = context.pendingTurn
    if (!pendingTurn || !request.params || request.params.threadId !== context.sessionToken ||
        (pendingTurn.turnId && request.params.turnId && request.params.turnId !== pendingTurn.turnId)) {
      reply({
        id: request.id,
        error: {
          code: -32001, message: "No matching active turn",
        },
      })
      return
    }

    if (request.method === "item/permissions/requestApproval") {
      // Match Orca's least-privilege fallback. A generic approval cannot express filesystem scope.
      reply({ id: request.id, result: { permissions: {}, scope: "turn", strictAutoReview: true } })
      return
    }
    if (request.method === "mcpServer/elicitation/request") {
      const result = await answerMcpForm(request.params, async tool => {
        pendingTurn.queue.push({ type: "transcript", entry: timestamped({ kind: "tool_call", tool }) })
        return pendingTurn.onToolRequest({ tool, signal })
      })
      reply({ id: request.id, result })
      return
    }

    if (request.method === "item/tool/requestUserInput") {
      const questions = toAskUserQuestionItems(request.params)
      const toolId = request.params.itemId + "-" + crypto.randomUUID()
      const toolRequest: HarnessToolRequest = {
        clarification: request.params.questions.every(q => q.isSecret === false),
        tool: {
          kind: "tool",
          toolKind: "ask_user_question",
          toolName: "AskUserQuestion",
          toolId,
          input: { questions },
          rawInput: {
            questions: request.params.questions,
          },
        },
      }
      pendingTurn.queue.push({
        type: "transcript",
        entry: timestamped({
          kind: "tool_call",
          tool: toolRequest.tool,
        }),
      })

      const result = await pendingTurn.onToolRequest({ ...toolRequest, signal })
      reply({
        id: request.id,
        result: toToolRequestUserInputResponse(result, request.params.questions),
      })
      return
    }

    if (request.method === "item/tool/call") {
      pendingTurn.handledDynamicToolIds.add(request.params.callId)
      if (request.params.tool === "update_plan") {
        const args = asRecord(request.params.arguments)
        const plan = Array.isArray(args?.plan) ? args.plan : []
        const steps: TurnPlanStep[] = plan
          .map((entry) => asRecord(entry))
          .filter((entry): entry is Record<string, unknown> => Boolean(entry))
          .map((entry) => {
            const status: TurnPlanStep["status"] =
              entry.status === "completed"
                ? "completed"
                : entry.status === "inProgress" || entry.status === "in_progress"
                  ? "inProgress"
                  : "pending"
            return {
              step: typeof entry.step === "string" ? entry.step : "",
              status,
            }
          })
          .filter((step) => step.step.length > 0)

        if (steps.length > 0) {
          pendingTurn.latestPlanSteps = steps
          pendingTurn.latestPlanExplanation = typeof args?.explanation === "string" ? args.explanation : pendingTurn.latestPlanExplanation
          pendingTurn.queue.push({
            type: "transcript",
            entry: todoToolCall(request.params.callId, steps),
          })
          pendingTurn.queue.push({
            type: "transcript",
            entry: timestamped({
              kind: "tool_result",
              toolId: request.params.callId,
              content: "",
            }),
          })
        }

        reply({
          id: request.id,
          result: {
            contentItems: [],
            success: true,
          } satisfies DynamicToolCallResponse,
        })
        return
      }

      const payload = dynamicToolPayload(request.params.arguments)
      pendingTurn.queue.push({
        type: "transcript",
        entry: genericDynamicToolCall(request.params.callId, request.params.tool, payload),
      })
      const errorMessage = `Unsupported dynamic tool call: ${request.params.tool}`
      pendingTurn.queue.push({
        type: "transcript",
        entry: timestamped({
          kind: "tool_result",
          toolId: request.params.callId,
          content: errorMessage,
          isError: true,
        }),
      })
      reply({
        id: request.id,
        result: {
          contentItems: [{ type: "inputText", text: errorMessage }],
          success: false,
        } satisfies DynamicToolCallResponse,
      })
      return
    }

    if (request.method === "item/commandExecution/requestApproval") {
      const decision = await pendingTurn.onApprovalRequest?.({
        requestId: request.id,
        kind: "command_execution",
        params: request.params,
      }) ?? await this.requestApprovalFromUser(pendingTurn, signal, "command_execution", request.params)
      reply({
        id: request.id,
        result: {
          decision,
        } satisfies CommandExecutionRequestApprovalResponse,
      })
      return
    }

    const decision = await pendingTurn.onApprovalRequest?.({
      requestId: request.id,
      kind: "file_change",
      params: request.params,
    }) ?? await this.requestApprovalFromUser(pendingTurn, signal, "file_change", request.params)
    reply({
      id: request.id,
      result: {
        decision,
      } satisfies FileChangeRequestApprovalResponse,
    })
  }

  private async requestApprovalFromUser(
    pendingTurn: PendingTurn,
    signal: AbortSignal,
    kind: "command_execution" | "file_change",
    params: CommandExecutionRequestApprovalParams | FileChangeRequestApprovalParams,
  ): Promise<CommandExecutionApprovalDecision> {
    const command = kind === "command_execution"
      ? (params as CommandExecutionRequestApprovalParams).command
      : null
    const details = [
      params.reason,
      command ? `Command: ${command}` : null,
      kind === "command_execution"
        ? (params as CommandExecutionRequestApprovalParams).cwd
        : (params as FileChangeRequestApprovalParams).grantRoot,
    ].filter(Boolean).join("\n")
    const toolId = `approval-${crypto.randomUUID()}`
    const question = {
      id: "decision",
      header: "Codex approval",
      question: details || (kind === "command_execution" ? "Allow this command?" : "Allow this file change?"),
      options: [
        { label: "Allow once" },
        { label: "Allow for session" },
        { label: "Decline" },
      ],
    }
    const tool: HarnessToolRequest["tool"] = {
      kind: "tool",
      toolKind: "ask_user_question",
      toolName: "AskUserQuestion",
      toolId,
      input: { questions: [question] },
      rawInput: { questions: [question], approvalKind: kind },
    }
    pendingTurn.queue.push({
      type: "transcript",
      entry: timestamped({ kind: "tool_call", tool }),
    })
    const result = await pendingTurn.onToolRequest({ tool, signal })
    const answers = (result as { answers?: Record<string, string[]> } | null)?.answers
    const choice = answers?.decision?.[0]
    if (choice === "Allow once") return "accept"
    if (choice === "Allow for session") return "acceptForSession"
    return "decline"
  }

  private async handleNotification(context: SessionContext, notification: ServerNotification) {
    if (!asRecord(notification.params)) return
    if (notification.method === "thread/started") {
      context.sessionToken = notification.params.thread.id
      if (context.pendingTurn) {
        context.pendingTurn.queue.push({
          type: "session_token",
          sessionToken: notification.params.thread.id,
        })
      }
      return
    }

    const pendingTurn = context.pendingTurn
    if (!pendingTurn) return
    if (!pendingTurn.collectStatistics()) pendingTurn.statistics = null
    const scope = notification.params as { threadId?: string; turnId?: string }
    if (scope.threadId && scope.threadId !== context.sessionToken) return
    if (scope.turnId && pendingTurn.turnId && scope.turnId !== pendingTurn.turnId) return

    switch (notification.method) {
      case "serverRequest/resolved": {
        const id = notification.params.requestId
        pendingTurn.prompts.get(id)?.abort()
        pendingTurn.prompts.delete(id)
        return
      }
      case "thread/goal/updated": {
        const goal = notification.params.goal
        if (typeof goal?.status === "string" && typeof goal.objective === "string")
          pendingTurn.queue.push({ type: "transcript", entry: timestamped({ kind: "status", activityKey: "codex-goal", status: `Goal (${goal.status}): ${goal.objective}` }) })
        return
      }
      case "thread/goal/cleared":
        pendingTurn.queue.push({ type: "transcript", entry: timestamped({ kind: "status", activityKey: "codex-goal", status: "Goal cleared" }) })
        return
      case "item/agentMessage/delta":
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        pendingTurn.statistics?.delta({ type: notification.method === "item/agentMessage/delta" ? "text-delta" : "reasoning-delta", text: notification.params.delta })
        return
      case "thread/tokenUsage/updated":
        // Fork/resume hydration has no turn: it describes inherited history,
        // not a new assistant settlement, even if it arrives during turn/start.
        if (notification.params.turnId === "") return
        if (!pendingTurn.turnId) {
          pendingTurn.usageBeforeStart.push({ notification: notification.params, receivedAt: Date.now() })
          return
        }
        this.handleTokenUsageUpdated(pendingTurn, notification.params)
        return
      case "turn/plan/updated":
        this.handlePlanUpdated(pendingTurn, notification.params)
        return
      case "item/started":
        this.handleItemStarted(pendingTurn, notification.params)
        return
      case "item/completed":
        this.handleItemCompleted(context, pendingTurn, notification.params)
        return
      case "item/plan/delta":
        this.handlePlanDelta(pendingTurn, notification.params)
        return
      case "turn/completed":
        await this.handleTurnCompleted(context, notification.params)
        return
      case "thread/compacted":
        this.handleContextCompacted(pendingTurn, notification.params)
        return
      case "error": {
        const { threadId, turnId, willRetry, error } = notification.params
        if (threadId && threadId !== context.sessionToken) return
        if (turnId && pendingTurn.turnId && turnId !== pendingTurn.turnId) return
        if (willRetry) {
          pendingTurn.statistics?.retry()
          // Even "Reconnecting... 5/5" is progress while the last retry runs.
          // Keep the turn and pending RPCs alive for recovery or terminal events.
          pendingTurn.queue.push({
            type: "transcript",
            entry: timestamped({ kind: "status", status: error.message }),
          })
          return
        }
        this.failContext(context, error.message)
        return
      }
      default:
        return
    }
  }

  private handleItemStarted(pendingTurn: PendingTurn, notification: ItemStartedNotification) {
    if (notification.item.type === "plan") {
      pendingTurn.planTextByItemId.set(notification.item.id, notification.item.text)
      pendingTurn.latestPlanText = notification.item.text
      return
    }

    if (
      notification.item.type === "commandExecution"
      || notification.item.type === "webSearch"
      || notification.item.type === "mcpToolCall"
      || notification.item.type === "dynamicToolCall"
      || notification.item.type === "collabAgentToolCall"
      || notification.item.type === "fileChange"
      || notification.item.type === "error"
    ) {
      if (pendingTurn.handledDynamicToolIds.has(notification.item.id)) {
        return
      }
      if (notification.item.type === "webSearch" && !webSearchQuery(notification.item)) {
        return
      }
    }

    const entries = itemToToolCalls(notification.item)
    for (const entry of entries) {
      if (entry.kind === "tool_call") {
        pendingTurn.statistics?.toolCall(entry.tool.toolId)
        pendingTurn.startedToolIds.add(entry.tool.toolId)
      }
      pendingTurn.queue.push({ type: "transcript", entry })
    }
  }

  private handleItemCompleted(
    context: SessionContext,
    pendingTurn: PendingTurn,
    notification: ItemCompletedNotification,
  ) {
    if (notification.item.type === "agentMessage") {
      const item = notification.item
      if (pendingTurn.completedItemIds.has(item.id)) return
      pendingTurn.completedItemIds.add(item.id)
      const threadId = notification.threadId || context.sessionToken || ""
      const originTurnId = notification.turnId || pendingTurn.turnId || ""
      const asyncQuestion = asyncQuestionContextFromItem(
        item as unknown as Record<string, unknown>,
        threadId,
        originTurnId,
      )
      pendingTurn.queue.push({
        type: "transcript",
        entry: timestamped({
          kind: "assistant_text",
          ...(item.phase === "final_answer" ? { finalAnswer: true } : {}),
          text: notification.item.text,
          ...(asyncQuestion ? { asyncQuestion } : {}),
        }),
      })
      if (pendingTurn.pendingWebSearchResultToolId && notification.item.text.trim()) {
        pendingTurn.queue.push({
          type: "transcript",
          entry: timestamped({
            kind: "tool_result",
            toolId: pendingTurn.pendingWebSearchResultToolId,
            content: notification.item.text,
          }),
        })
        pendingTurn.pendingWebSearchResultToolId = null
      }
      return
    }

    if (notification.item.type === "plan") {
      pendingTurn.planTextByItemId.set(notification.item.id, notification.item.text)
      pendingTurn.latestPlanText = notification.item.text
      return
    }

    if (pendingTurn.handledDynamicToolIds.has(notification.item.id)) {
      return
    }

    const startedEntries = itemToToolCalls(notification.item)
    for (const entry of startedEntries) {
      if (entry.kind !== "tool_call") {
        continue
      }
      if (pendingTurn.startedToolIds.has(entry.tool.toolId)) {
        continue
      }
      pendingTurn.startedToolIds.add(entry.tool.toolId)
      pendingTurn.queue.push({ type: "transcript", entry })
    }

    const resultEntries = itemToToolResults(notification.item)
    for (const entry of resultEntries) {
      if (entry.kind === "tool_result") pendingTurn.statistics?.toolResult(entry.toolId)
      pendingTurn.queue.push({ type: "transcript", entry })
      if (notification.item.type === "webSearch" && entry.kind === "tool_result" && !entry.isError) {
        pendingTurn.pendingWebSearchResultToolId = notification.item.id
      }
    }
  }

  private handlePlanUpdated(pendingTurn: PendingTurn, notification: TurnPlanUpdatedNotification) {
    pendingTurn.latestPlanExplanation = notification.explanation ?? null
    pendingTurn.latestPlanSteps = notification.plan
    if (notification.plan.length === 0) {
      return
    }
    pendingTurn.todoSequence += 1
    pendingTurn.queue.push({
      type: "transcript",
      entry: todoToolCall(
        `${notification.turnId}:todo-${pendingTurn.todoSequence}`,
        notification.plan
      ),
    })
  }

  private handlePlanDelta(pendingTurn: PendingTurn, notification: PlanDeltaNotification) {
    const current = pendingTurn.planTextByItemId.get(notification.itemId) ?? ""
    const next = `${current}${notification.delta}`
    pendingTurn.planTextByItemId.set(notification.itemId, next)
    pendingTurn.latestPlanText = next
  }

  private handleContextCompacted(pendingTurn: PendingTurn, _notification: ContextCompactedNotification) {
    pendingTurn.queue.push({
      type: "transcript",
      entry: timestamped({ kind: "compact_boundary" }),
    })
  }

  private handleTokenUsageUpdated(
    pendingTurn: PendingTurn,
    notification: ThreadTokenUsageUpdatedNotification,
    receivedAt = Date.now(),
  ) {
    const counters = notification.tokenUsage
    const raw = counters.last_token_usage ?? counters.last
    const mapped = pendingTurn.statistics ? providerUsage(raw, "codex") : null
    const signature = pendingTurn.statistics ? JSON.stringify(counters.total_token_usage ?? counters.total ?? raw) : undefined
    if (mapped && pendingTurn.lastUsageSignature !== signature) {
      const total = providerUsage(counters.total_token_usage ?? counters.total, "codex")
      pendingTurn.statistics?.complete(mapped, receivedAt, total ? {
        uncachedInputTokens: total.inputTokens, outputTokens: total.outputTokens,
        cacheReadTokens: total.cacheReadTokens ?? 0, cacheWriteTokens: total.cacheWriteTokens ?? 0,
      } : undefined)
      pendingTurn.lastUsageSignature = signature
    }
    const usage = normalizeCodexTokenUsage(notification)
    if (!usage) {
      return
    }

    pendingTurn.queue.push({
      type: "transcript",
      entry: timestamped({
        kind: "context_window_updated",
        usage,
      }),
    })
  }

  private async handleTurnCompleted(context: SessionContext, notification: TurnCompletedNotification) {
    const pendingTurn = context.pendingTurn
    if (!pendingTurn) return
    if (pendingTurn.turnId && notification.turn.id !== pendingTurn.turnId) return
    revokePrompts(pendingTurn)
    pendingTurn.statistics?.end()
    const status = notification.turn.status
    const isCancelled = status === "interrupted"
    const isError = status === "failed"
    pendingTurn.pendingWebSearchResultToolId = null

    if (!isCancelled && !isError && pendingTurn.planMode) {
      const planText = pendingTurn.latestPlanText?.trim()
        || renderPlanMarkdownFromSteps(pendingTurn.latestPlanSteps).trim()

      if (planText) {
        pendingTurn.turnId = null
        const tool = {
          kind: "tool" as const,
          toolKind: "exit_plan_mode" as const,
          toolName: "ExitPlanMode",
          toolId: `${notification.turn.id}:exit-plan`,
          input: {
            plan: planText,
            summary: pendingTurn.latestPlanExplanation ?? undefined,
          },
          rawInput: {
            plan: planText,
            summary: pendingTurn.latestPlanExplanation ?? undefined,
          },
        }
        pendingTurn.queue.push({
          type: "transcript",
          entry: timestamped({
            kind: "tool_call",
            tool,
          }),
        })
        await pendingTurn.onToolRequest({ tool })
        pendingTurn.resolved = true
        pendingTurn.queue.finish()
        revokePrompts(context.pendingTurn)
        context.pendingTurn = null
        return
      }
    }

    pendingTurn.resolved = true
    const entry = timestamped({
      kind: "result",
      subtype: isCancelled ? "cancelled" : isError ? "error" : "success",
      isError,
      durationMs: 0,
      result: notification.turn.error?.message ?? "",
    })
    if (status === "completed" && pendingTurn.allowPromptPrediction && !pendingTurn.planMode && !context.samplingUnsupported) {
      context.prediction = { resultId: entry._id, turnId: notification.turn.id }
    }
    pendingTurn.queue.push({ type: "transcript", entry })
    pendingTurn.queue.finish()
    context.pendingTurn = null
  }

  private failContext(context: SessionContext, message: string) {
    const pendingTurn = context.pendingTurn
    if (pendingTurn && !pendingTurn.resolved) {
      pendingTurn.queue.push({
        type: "transcript",
        entry: timestamped({
          kind: "result",
          subtype: "error",
          isError: true,
          durationMs: 0,
          result: message,
        }),
      })
      pendingTurn.queue.finish()
      revokePrompts(context.pendingTurn)
      context.pendingTurn = null
    }

    for (const pending of context.pendingRequests.values()) {
      pending.reject(new Error(message))
    }
    context.pendingRequests.clear()
    context.closed = true
  }

  private async sendRequest<TResult>(context: SessionContext, method: string, params: unknown, id: CodexRequestId = randomUUID()): Promise<TResult> {
    const promise = new Promise<TResult>((resolve, reject) => {
      context.pendingRequests.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
      })
    })
    // An unacknowledged steer must not block every later follow-up on this thread.
    const timer = method === "turn/steer" ? setTimeout(() => {
      const request = context.pendingRequests.get(id)
      context.pendingRequests.delete(id)
      request?.reject(new Error("Codex did not acknowledge the follow-up"))
    }, 15_000) : undefined
    try {
      this.writeMessage(context, { id, method, params })
      return await promise
    } finally {
      if (timer) clearTimeout(timer)
      context.pendingRequests.delete(id)
    }
  }

  private writeMessage(context: SessionContext, message: Record<string, unknown>) {
    context.child.stdin.write(`${JSON.stringify(message)}\n`)
  }
}
