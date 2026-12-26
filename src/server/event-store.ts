import { hasPackedHistory, historyState, setHistoryState, optimizeHistory } from "./storage-history"
import { readHistoryRecord } from "./storage-history"
import { profileHome } from "./windows-storage"
import { workspaceDescription } from "../shared/workspace-description"
import { createForkSessionStatistics, updateSessionStatistics, type StatisticsInput, type SessionStatistics } from "../shared/session-statistics"
import { isAddonProvider } from "../shared/types"
import { createReadStream } from "node:fs"
import { appendFile, copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { createInterface } from "node:readline"
import { getDataDir, LOG_PREFIX } from "../shared/branding"
import { CHAT_HISTORY_RAW_ENTRY_SAFETY_LIMIT, INITIAL_CHAT_HISTORY_SERIALIZED_BYTE_LIMIT } from "../shared/transcript-history"
import { TranscriptRetention } from "./transcript-retention"
import type { AgentProvider, AsyncQuestionResponse, ChatHistoryPage, ChatHistorySnapshot, ChatToolDetails, ChatTurnPreferences, QueuedChatMessage, TranscriptEntry } from "../shared/types"
import { STORE_VERSION } from "../shared/types"
import {
  type AsyncQuestionEvent,
  type ChatEvent,
  type ProjectEvent,
  type QueuedMessageEvent,
  type SnapshotFile,
  type StoreEvent,
  type StoreState,
  type TurnEvent,
  cloneTranscriptEntries,
  createEmptyState,
} from "./events"
import { resolveLocalPath } from "./paths"
import {
  HistoryCursorExpiredError,
  MAX_HISTORY_PAGE_SIZE,
  TranscriptPager,
  createTranscriptRevision,
} from "./transcript-pager"
import {
  getTranscriptMessagesSerializedBytes,
  selectTranscriptWindowFromEntries,
} from "./transcript-window"
import { compactHistoricalToolEntries, getHistoricalTransportBudgetBytes } from "./transcript-history-transport"

const COMPACTION_THRESHOLD_BYTES = 2 * 1024 * 1024
const STALE_EMPTY_CHAT_MAX_AGE_MS = 30 * 60 * 1000
const SIDEBAR_PROJECT_ORDER_FILE = "sidebar-order.json"

function normalizeSidebarProjectOrder(value: unknown) {
  if (!Array.isArray(value)) {
    return []
  }

  const seen = new Set<string>()
  const projectIds: string[] = []
  for (const entry of value) {
    if (typeof entry !== "string") continue
    const projectId = entry.trim()
    if (!projectId || seen.has(projectId)) continue
    seen.add(projectId)
    projectIds.push(projectId)
  }

  return projectIds
}

function cloneChatTurnPreferences(preferences: ChatTurnPreferences): ChatTurnPreferences {
  if (preferences.provider === "deepseek" || (preferences.provider === "gemini" || preferences.provider === "agy")) return { ...preferences, modelOptions: { ...preferences.modelOptions } }
  return preferences.provider === "claude"
    ? { ...preferences, modelOptions: { ...preferences.modelOptions } }
    : { ...preferences, modelOptions: { ...preferences.modelOptions } }
}

function sameChatTurnPreferences(left: ChatTurnPreferences | null | undefined, right: ChatTurnPreferences) {
  return left?.provider === right.provider
    && left.model === right.model
    && left.permissionMode === right.permissionMode
    && left.modelOptions.reasoningEffort === right.modelOptions.reasoningEffort
    && (left.provider === "deepseek" || (left.provider === "gemini" || left.provider === "agy") ? right.provider === left.provider : left.provider === "claude"
      ? right.provider === "claude" && left.modelOptions.contextWindow === right.modelOptions.contextWindow && left.modelOptions.fastMode === right.modelOptions.fastMode
      : right.provider === "codex" && left.modelOptions.fastMode === right.modelOptions.fastMode)
}

function isSendToStartingProfilingEnabled() {
  return process.env.STILLON_PROFILE_SEND_TO_STARTING === "1"
}

function logSendToStartingProfile(stage: string, details?: Record<string, unknown>) {
  if (!isSendToStartingProfilingEnabled()) {
    return
  }

  console.log("[stillon/send->starting][server]", JSON.stringify({
    stage,
    ...details,
  }))
}

interface LegacyTranscriptStats {
  hasLegacyData: boolean
  sources: Array<"snapshot" | "messages_log">
  chatCount: number
  entryCount: number
}

interface ParsedReplayEvent {
  event: StoreEvent
  sourceIndex: number
  lineIndex: number
}

function getReplayEventPriority(event: StoreEvent) {
  switch (event.type) {
    case "project_opened":
    case "project_description_set":
    case "project_sidebar_renamed":
    case "project_removed":
      return 0
    case "chat_created":
      return 1
    case "chat_pin_set":
    case "chat_renamed":
    case "chat_provider_set":
    case "chat_turn_preferences_set":
    case "chat_plan_mode_set":
      return 2
    case "message_appended":
    case "chat_statistics_set":
    case "chat_transcript_metadata_set":
      return 3
    case "queued_message_updated":
    case "queued_message_enqueued":
    case "queued_message_removed":
      return 4
    case "turn_started":
      return 5
    case "session_token_set":
    case "codex_transport_set":
      return 6
    case "pending_fork_session_token_set":
      return 6
    case "turn_cancelled":
      return 7
    case "turn_finished":
    case "turn_failed":
      return 8
    case "chat_read_state_set":
      return 9
    case "async_question_response_recorded":
      return 9
    case "chat_deleted":
    case "chat_archived":
    case "chat_unarchived":
      return 10
  }
}

function encodeHistoryCursor(index: number) {
  return `idx:${index}`
}

function decodeCursor(cursor: string) {
  if (cursor.startsWith("idx:")) {
    const value = Number.parseInt(cursor.slice("idx:".length), 10)
    if (!Number.isInteger(value) || value < 0) {
      throw new Error("Invalid history cursor")
    }
    return value
  }

  throw new Error("Invalid history cursor")
}

function getHistorySnapshot(page: ChatHistoryPage, recentLimit: number): ChatHistorySnapshot {
  return {
    hasOlder: page.hasOlder,
    olderCursor: page.olderCursor,
    recentLimit,
    revision: page.revision,
  }
}

function getForkedChatTitle(title: string) {
  const trimmed = title.trim()
  if (!trimmed) return "Fork: New Chat"
  return trimmed.startsWith("Fork: ") ? trimmed : `Fork: ${trimmed}`
}

export class EventStore {
  onTranscriptAppend?: (workspace: string, chat: string, entry: TranscriptEntry, runId?: string) => void
  readonly dataDir: string
  readonly state: StoreState = createEmptyState()
  private statisticsWriteChain = Promise.resolve()
  private statisticsWriting = false
  private statisticsTimer: ReturnType<typeof setTimeout> | null = null
  private statisticsPublishTimer: ReturnType<typeof setTimeout> | null = null
  private statisticsInputs: Array<{ chatId: string; epoch: string; input: StatisticsInput }> = []
  private statisticsInputBytes = 0
  private readonly statisticsDirty = new Set<string>()
  private readonly statisticsUnpublished = new Set<string>()
  private readonly publishedStatistics = new Map<string, SessionStatistics | null>()
  private readonly statisticsStopped = new Set<string>()
  private statisticsWindow: string | null = null
  private statisticsListener: ((chatId: string) => void) | null = null
  private readonly statisticsLogPath: string
  private readonly retention = new Map<string, TranscriptRetention>()
  private writeChain = Promise.resolve()
  private readonly snapshotPath: string
  private readonly snapshotBackupPath: string
  private readonly projectsLogPath: string
  private readonly chatsLogPath: string
  private readonly messagesLogPath: string
  private readonly queuedMessagesLogPath: string
  private readonly turnsLogPath: string
  private readonly asyncResponsesLogPath: string
  private readonly transcriptsDir: string
  private readonly sidebarProjectOrderPath: string
  /** Answer journal, keyed by chat then questionKey. Not part of the snapshot. */
  private readonly asyncQuestionResponsesByChatId = new Map<string, Map<string, AsyncQuestionResponse>>()
  /** Every recorded submission, keyed by chat then submissionId, for exact retries. */
  private readonly asyncQuestionSubmissionsByChatId = new Map<string, Map<string, AsyncQuestionResponse>>()
  private legacyMessagesByChatId = new Map<string, TranscriptEntry[]>()
  private legacySidebarProjectOrder: string[] = []
  private sidebarProjectOrder: string[] = []
  private snapshotHasLegacyMessages = false
  private readonly transcriptPager = new TranscriptPager()
  private readonly transcriptRevisions = new Map<string, string>()
  private replayArchivedLogs = false

  constructor(dataDir = path.normalize(getDataDir(profileHome())), private readonly statisticsEpoch: () => string | null = () => null) {
    this.dataDir = dataDir
    this.snapshotPath = path.join(this.dataDir, "snapshot.json")
    this.snapshotBackupPath = `${this.snapshotPath}.bak`
    this.projectsLogPath = path.join(this.dataDir, "projects.jsonl")
    this.statisticsLogPath = path.join(this.dataDir, "statistics.jsonl")
    this.chatsLogPath = path.join(this.dataDir, "chats.jsonl")
    this.messagesLogPath = path.join(this.dataDir, "messages.jsonl")
    this.queuedMessagesLogPath = path.join(this.dataDir, "queued-messages.jsonl")
    this.turnsLogPath = path.join(this.dataDir, "turns.jsonl")
    this.asyncResponsesLogPath = path.join(this.dataDir, "async-question-responses.jsonl")
    this.transcriptsDir = path.join(this.dataDir, "transcripts")
    this.sidebarProjectOrderPath = path.join(this.dataDir, SIDEBAR_PROJECT_ORDER_FILE)
  }

  async initialize() {
    await mkdir(this.dataDir, { recursive: true })
    await mkdir(this.transcriptsDir, { recursive: true })
    await this.ensureFile(this.projectsLogPath)
    await this.ensureFile(this.chatsLogPath)
    await this.ensureFile(this.statisticsLogPath)
    await this.ensureFile(this.messagesLogPath)
    await this.ensureFile(this.queuedMessagesLogPath)
    await this.ensureFile(this.turnsLogPath)
    await this.ensureFile(this.asyncResponsesLogPath)
    await this.loadSnapshot()
    await this.replayLogs()
    for (const chat of this.state.chatsById.values()) {
      const stats = chat.statisticsState?.stats
      if (!chat.deletedAt && stats && (stats.openStep || Object.keys(stats.pendingCalls).length)) await this.finishStatistics(chat.id)
    }
    await this.flushStatistics()
    await this.restoreTranscriptMetadata()
    await this.loadSidebarProjectOrder()
    if (!(await this.hasLegacyTranscriptData()) && await this.shouldCompact()) {
      await this.compact()
    }
  }

  private async ensureFile(filePath: string) {
    const file = Bun.file(filePath)
    if (!(await file.exists())) {
      await Bun.write(filePath, "")
    }
  }

  private async loadSnapshot() {
    const primaryResult = await this.loadSnapshotFile(this.snapshotPath)
    if (primaryResult !== "invalid") return

    await this.quarantineFile(this.snapshotPath)
    this.resetState()
    this.clearLegacyTranscriptState()
    this.replayArchivedLogs = true

    const backupResult = await this.loadSnapshotFile(this.snapshotBackupPath)
    if (backupResult === "invalid") {
      await this.quarantineFile(this.snapshotBackupPath)
      this.resetState()
      this.clearLegacyTranscriptState()
    }
  }

  private async loadSnapshotFile(snapshotPath: string): Promise<"missing" | "loaded" | "invalid"> {
    const file = Bun.file(snapshotPath)
    if (!(await file.exists())) return "missing"

    try {
      const text = await file.text()
      if (!text.trim()) return "missing"
      const parsed = JSON.parse(text) as SnapshotFile
      if (parsed.v !== STORE_VERSION) {
        console.warn(`${LOG_PREFIX} Ignoring incompatible snapshot ${path.basename(snapshotPath)} for store version ${STORE_VERSION}`)
        return "invalid"
      }
      for (const project of parsed.projects) {
        this.state.projectsById.set(project.id, { ...project })
        this.state.projectIdsByPath.set(project.localPath, project.id)
      }
      for (const chat of parsed.chats) {
        this.state.chatsById.set(chat.id, {
          ...chat,
          unread: chat.unread ?? false,
          pendingForkSessionToken: chat.pendingForkSessionToken ?? null,
          lastTurnPreferences: chat.lastTurnPreferences
            ? cloneChatTurnPreferences(chat.lastTurnPreferences)
            : null,
        })
      }
      this.legacySidebarProjectOrder = normalizeSidebarProjectOrder(parsed.sidebarProjectOrder)
      if (parsed.queuedMessages?.length) {
        for (const queuedSet of parsed.queuedMessages) {
          this.state.queuedMessagesByChatId.set(queuedSet.chatId, queuedSet.entries.map((entry) => ({
            ...entry,
            attachments: [...entry.attachments],
          })))
        }
      }
      if (parsed.messages?.length) {
        this.snapshotHasLegacyMessages = true
        for (const messageSet of parsed.messages) {
          this.legacyMessagesByChatId.set(messageSet.chatId, cloneTranscriptEntries(messageSet.entries))
        }
      }
      return "loaded"
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to load snapshot ${path.basename(snapshotPath)}, attempting recovery:`, error)
      return "invalid"
    }
  }

  private async quarantineFile(filePath: string) {
    const file = Bun.file(filePath)
    if (!(await file.exists())) return

    const quarantinePath = `${filePath}.corrupt-${Date.now()}-${crypto.randomUUID()}`
    try {
      await rename(filePath, quarantinePath)
      console.warn(`${LOG_PREFIX} Isolated corrupt storage file at ${path.basename(quarantinePath)}`)
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to isolate corrupt storage file ${path.basename(filePath)}:`, error)
    }
  }

  private resetState() {
    this.state.projectsById.clear()
    this.state.projectIdsByPath.clear()
    this.state.chatsById.clear()
    this.state.queuedMessagesByChatId.clear()
    this.sidebarProjectOrder = []
    this.legacySidebarProjectOrder = []
    this.transcriptRevisions.clear()
  }

  private clearLegacyTranscriptState() {
    this.legacyMessagesByChatId.clear()
    this.snapshotHasLegacyMessages = false
  }

  private async loadSidebarProjectOrder() {
    const file = Bun.file(this.sidebarProjectOrderPath)
    if (await file.exists()) {
      try {
        const text = await file.text()
        if (!text.trim()) {
          this.sidebarProjectOrder = []
          return
        }
        this.sidebarProjectOrder = normalizeSidebarProjectOrder(JSON.parse(text))
      } catch (error) {
        console.warn(`${LOG_PREFIX} Failed to load ${SIDEBAR_PROJECT_ORDER_FILE}, ignoring saved order:`, error)
        this.sidebarProjectOrder = []
      }
      return
    }

    const legacySidebarProjectOrder = await this.loadLegacySidebarProjectOrder()
    this.sidebarProjectOrder = legacySidebarProjectOrder
    if (legacySidebarProjectOrder.length > 0) {
      await this.writeSidebarProjectOrderFile(legacySidebarProjectOrder)
    }
  }

  private async loadLegacySidebarProjectOrder() {
    const fromProjectsLog = await this.readLegacySidebarProjectOrderFromProjectsLog()
    if (fromProjectsLog.length > 0) {
      return fromProjectsLog
    }
    return [...this.legacySidebarProjectOrder]
  }

  private async readLegacySidebarProjectOrderFromProjectsLog() {
    const file = Bun.file(this.projectsLogPath)
    if (!(await file.exists())) return []

    const text = await file.text()
    if (!text.trim()) return []

    const lines = text.split("\n")
    let lastNonEmpty = -1
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (lines[index].trim()) {
        lastNonEmpty = index
        break
      }
    }

    let projectIds: string[] = []
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim()
      if (!line) continue
      try {
        const event = JSON.parse(line) as {
          v?: number
          type?: string
          projectIds?: unknown
        }
        if (event.v !== STORE_VERSION || event.type !== "sidebar_project_order_set") {
          continue
        }
        projectIds = normalizeSidebarProjectOrder(event.projectIds)
      } catch (error) {
        if (index === lastNonEmpty) {
          console.warn(`${LOG_PREFIX} Ignoring corrupt trailing line in ${path.basename(this.projectsLogPath)} while migrating sidebar order`)
          return projectIds
        }
        console.warn(`${LOG_PREFIX} Failed to migrate sidebar order from ${path.basename(this.projectsLogPath)}:`, error)
        return []
      }
    }

    return projectIds
  }

  private async writeSidebarProjectOrderFile(projectIds: string[]) {
    await mkdir(this.dataDir, { recursive: true })
    await writeFile(this.sidebarProjectOrderPath, `${JSON.stringify(projectIds, null, 2)}\n`, "utf8")
  }

  private async replayLogs() {
    const logPaths = this.getEventLogPaths()
    const replayEvents: ParsedReplayEvent[] = []

    for (const [filePath, sourceIndex] of logPaths) {
      const archivePath = this.archivePath(filePath)
      if (this.replayArchivedLogs) {
        replayEvents.push(...await this.loadReplayEvents(archivePath, sourceIndex))
      }
      if (await this.shouldReplayCurrentLog(filePath, archivePath)) {
        replayEvents.push(...await this.loadReplayEvents(filePath, sourceIndex + logPaths.length))
      }
    }

    replayEvents
      .sort((left, right) => (
        left.event.timestamp - right.event.timestamp
        || getReplayEventPriority(left.event) - getReplayEventPriority(right.event)
        || left.sourceIndex - right.sourceIndex
        || left.lineIndex - right.lineIndex
      ))
      .forEach(({ event }) => {
        this.applyEvent(event)
      })
  }

  private async loadReplayEvents(filePath: string, sourceIndex: number): Promise<ParsedReplayEvent[]> {
    const file = Bun.file(filePath)
    if (!(await file.exists())) return []
    const text = await file.text()
    if (!text.trim()) return []

    const parsedEvents: ParsedReplayEvent[] = []
    const lines = text.split("\n")
    let lastNonEmpty = -1
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (lines[index].trim()) {
        lastNonEmpty = index
        break
      }
    }

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim()
      if (!line) continue
      try {
        const event = JSON.parse(line) as Partial<StoreEvent>
        if (event.v !== STORE_VERSION) {
          console.warn(`${LOG_PREFIX} Ignoring incompatible event in ${path.basename(filePath)}`)
          continue
        }
        if ((event as { type?: unknown }).type === "sidebar_project_order_set") {
          continue
        }
        parsedEvents.push({
          event: event as StoreEvent,
          sourceIndex,
          lineIndex: index,
        })
      } catch (error) {
        if (index === lastNonEmpty) {
          console.warn(`${LOG_PREFIX} Ignoring corrupt trailing line in ${path.basename(filePath)}`)
          return parsedEvents
        }
        console.warn(`${LOG_PREFIX} Failed to replay event in ${path.basename(filePath)}, skipping it:`, error)
      }
    }

    return parsedEvents
  }

  private applyEvent(event: StoreEvent) {
    switch (event.type) {
      case "project_opened": {
        const localPath = resolveLocalPath(event.localPath)
        const project = {
          id: event.projectId,
          localPath,
          title: event.title,
          createdAt: event.timestamp,
          updatedAt: event.timestamp,
        }
        this.state.projectsById.set(project.id, project)
        this.state.projectIdsByPath.set(localPath, project.id)
        break
      }
      case "project_removed": {
        const project = this.state.projectsById.get(event.projectId)
        if (!project) break
        project.deletedAt = event.timestamp
        project.updatedAt = event.timestamp
        this.state.projectIdsByPath.delete(project.localPath)
        break
      }
      case "project_description_set": {
        const project = this.getProject(event.projectId)
        if (!project) break
        if (event.description) project.description = event.description
        else delete project.description
        break
      }
      case "project_sidebar_renamed": {
        const project = this.state.projectsById.get(event.projectId)
        if (!project) break
        if (event.title) {
          project.sidebarTitle = event.title
        } else {
          delete project.sidebarTitle
        }
        project.updatedAt = event.timestamp
        break
      }
      case "chat_created": {
      const chat = {
          id: event.chatId,
          projectId: event.projectId,
          title: event.title,
          createdAt: event.timestamp,
          updatedAt: event.timestamp,
          unread: false,
          provider: null,
          lastTurnPreferences: null,
          planMode: false,
          sessionToken: null,
          codexTransport: null,
          pendingForkSessionToken: null,
          ...(event.statisticsEpoch ? { statisticsEpoch: event.statisticsEpoch } : {}),
          ...(event.statisticsEpoch && event.statisticsScope === "fork" ? { statisticsState: createForkSessionStatistics() } : {}),
          hasMessages: false,
          lastTurnOutcome: null,
        }
        this.state.chatsById.set(chat.id, chat)
        break
      }
      case "chat_statistics_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (chat) chat.statisticsState = event.statisticsState
        break
      }
      case "chat_transcript_metadata_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.hasMessages = event.hasMessages
        if (event.lastMessageAt !== undefined) {
          chat.lastMessageAt = Math.max(chat.lastMessageAt ?? event.lastMessageAt, event.lastMessageAt)
        }
        chat.transcriptMetadataOffset = event.transcriptMetadataOffset
        chat.updatedAt = Math.max(chat.updatedAt, event.timestamp)
        break
      }
      case "chat_pin_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (chat) chat.pinned = event.pinned
        break
      }
      case "chat_renamed": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.title = event.title
        chat.updatedAt = event.timestamp
        break
      }
      case "async_question_response_recorded": {
        const response = event.response
        if (!response || typeof response.questionKey !== "string" || typeof response.chatId !== "string") break
        let byKey = this.asyncQuestionResponsesByChatId.get(response.chatId)
        if (!byKey) {
          byKey = new Map()
          this.asyncQuestionResponsesByChatId.set(response.chatId, byKey)
        }
        byKey.set(response.questionKey, response)
        if (typeof response.submissionId === "string" && response.submissionId) {
          let bySubmission = this.asyncQuestionSubmissionsByChatId.get(response.chatId)
          if (!bySubmission) {
            bySubmission = new Map()
            this.asyncQuestionSubmissionsByChatId.set(response.chatId, bySubmission)
          }
          bySubmission.set(response.submissionId, response)
        }
        break
      }
      case "chat_deleted": {
        this.retention.delete(event.chatId)
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.deletedAt = event.timestamp
        chat.updatedAt = event.timestamp
        this.state.queuedMessagesByChatId.delete(event.chatId)
        this.asyncQuestionResponsesByChatId.delete(event.chatId)
        this.asyncQuestionSubmissionsByChatId.delete(event.chatId)
        break
      }
      case "chat_archived": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.archivedAt = event.timestamp
        chat.updatedAt = event.timestamp
        break
      }
      case "chat_unarchived": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        delete chat.archivedAt
        chat.updatedAt = event.timestamp
        break
      }
      case "chat_provider_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.provider = event.provider
        chat.updatedAt = event.timestamp
        break
      }
      case "chat_turn_preferences_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.provider = event.preferences.provider
        chat.lastTurnPreferences = cloneChatTurnPreferences(event.preferences)
        chat.updatedAt = event.timestamp
        break
      }
      case "chat_plan_mode_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.planMode = event.planMode
        chat.updatedAt = event.timestamp
        break
      }
      case "chat_read_state_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.unread = event.unread
        chat.updatedAt = event.timestamp
        break
      }
      case "message_appended": {
        this.applyMessageMetadata(event.chatId, event.entry)
        const existing = this.legacyMessagesByChatId.get(event.chatId) ?? []
        existing.push({ ...event.entry })
        this.legacyMessagesByChatId.set(event.chatId, existing)
        break
      }
      case "queued_message_updated": {
        const queue = this.state.queuedMessagesByChatId.get(event.chatId) ?? []
        const i = queue.findIndex(item => item.id === event.queuedMessageId)
        const item = queue[i]
        if (!item) break
        const { move, targetId, ...patch } = event.patch
        queue[i] = { ...item, ...patch }
        const j = targetId ? queue.findIndex(entry => entry.id === targetId) : i + (move === "up" ? -1 : 1)
        if ((move || targetId) && queue[j]) queue.splice(j, 0, ...queue.splice(i, 1))
        break
      }
      case "queued_message_enqueued": {
        const existing = this.state.queuedMessagesByChatId.get(event.chatId) ?? []
        existing.push({
          ...event.message,
          attachments: [...event.message.attachments],
        })
        this.state.queuedMessagesByChatId.set(event.chatId, existing)
        const chat = this.state.chatsById.get(event.chatId)
        if (chat) {
          chat.updatedAt = event.timestamp
        }
        break
      }
      case "queued_message_removed": {
        const existing = this.state.queuedMessagesByChatId.get(event.chatId) ?? []
        const next = existing.filter((entry) => entry.id !== event.queuedMessageId)
        if (next.length > 0) {
          this.state.queuedMessagesByChatId.set(event.chatId, next)
        } else {
          this.state.queuedMessagesByChatId.delete(event.chatId)
        }
        const chat = this.state.chatsById.get(event.chatId)
        if (chat) {
          chat.updatedAt = event.timestamp
        }
        break
      }
      case "turn_started": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.updatedAt = event.timestamp
        break
      }
      case "turn_finished": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.updatedAt = event.timestamp
        chat.unread = true
        chat.lastTurnOutcome = "success"
        break
      }
      case "turn_failed": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.updatedAt = event.timestamp
        chat.unread = true
        chat.lastTurnOutcome = "failed"
        break
      }
      case "turn_cancelled": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.updatedAt = event.timestamp
        chat.lastTurnOutcome = "cancelled"
        break
      }
      case "session_token_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.sessionToken = event.sessionToken
        chat.updatedAt = event.timestamp
        break
      }
      case "codex_transport_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.codexTransport = event.codexTransport
        chat.updatedAt = event.timestamp
        break
      }
      case "pending_fork_session_token_set": {
        const chat = this.state.chatsById.get(event.chatId)
        if (!chat) break
        chat.pendingForkSessionToken = event.pendingForkSessionToken
        chat.updatedAt = event.timestamp
        break
      }
    }
  }

  private applyMessageMetadata(chatId: string, entry: TranscriptEntry) {
    const chat = this.state.chatsById.get(chatId)
    if (!chat) return
    chat.hasMessages = true
    if (entry.kind === "user_prompt") {
      chat.lastMessageAt = Math.max(chat.lastMessageAt ?? entry.createdAt, entry.createdAt)
    }
    chat.updatedAt = Math.max(chat.updatedAt, entry.createdAt)
  }

  // Persist before the transcript checkpoint so recovery also repairs a crash
  // between writing the scheduled prompt and restoring the chat to the sidebar.
  private async restoreScheduledChat(chatId: string, entry: TranscriptEntry) {
    const chat = this.requireChat(chatId)
    if (entry.kind !== "user_prompt" || !entry.scheduleSource || !chat.archivedAt || entry.createdAt < chat.archivedAt) return
    const event: ChatEvent = { v: STORE_VERSION, type: "chat_unarchived", timestamp: entry.createdAt, chatId }
    await appendFile(this.chatsLogPath, `${JSON.stringify(event)}\n`, "utf8")
    this.applyEvent(event)
  }

  private async persistTranscriptMetadata(chatId: string, transcriptMetadataOffset: number) {
    const chat = this.requireChat(chatId)
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_transcript_metadata_set",
      timestamp: Date.now(),
      chatId,
      hasMessages: chat.hasMessages ?? false,
      lastMessageAt: chat.lastMessageAt,
      transcriptMetadataOffset,
    }
    // Called inside the write chain or during initialization; using append()
    // here would queue behind the write that is waiting for this operation.
    await appendFile(this.chatsLogPath, `${JSON.stringify(event)}\n`, "utf8")
    this.applyEvent(event)
  }

  private async restoreTranscriptMetadata() {
    for (const chat of this.state.chatsById.values()) {
      if (chat.deletedAt || this.legacyMessagesByChatId.has(chat.id)) continue
      try {
        const snapshotEnd = await this.getTranscriptSize(chat.id)
        const savedOffset = chat.transcriptMetadataOffset
        const start = savedOffset !== undefined && savedOffset <= snapshotEnd ? savedOffset : 0
        if (start === snapshotEnd) continue
        const input = createReadStream(this.transcriptPath(chat.id), {
          encoding: "utf8",
          start,
          end: snapshotEnd - 1,
        })
        const lines = createInterface({ input, crlfDelay: Infinity })
        try {
          for await (const rawLine of lines) {
            const line = rawLine.trim()
            if (!line) continue
            const entry = readHistoryRecord(line)
            chat.hasMessages = true
            // Old forks have no byte checkpoint. Their inherited prompts
            // predate creation and must not replace the fork's own activity.
            if (savedOffset === undefined && chat.pendingForkSessionToken && entry.createdAt < chat.createdAt) continue
            this.applyMessageMetadata(chat.id, entry)
            await this.restoreScheduledChat(chat.id, entry)
          }
        } finally {
          lines.close()
          input.destroy()
        }
        await this.persistTranscriptMetadata(chat.id, snapshotEnd)
      } catch (error) {
        console.warn(`${LOG_PREFIX} Failed to restore transcript metadata for ${chat.id}:`, error)
      }
    }
  }

  private append<TEvent extends StoreEvent>(filePath: string, event: TEvent) {
    const payload = `${JSON.stringify(event)}\n`
    this.writeChain = this.writeChain.then(async () => {
      if (event.type === "turn_finished" || event.type === "turn_failed" || event.type === "turn_cancelled") {
        const tail = this.retention.get(event.chatId)?.finish()
        if (tail?.length) await this.writeTranscriptRows(event.chatId, tail)
        this.retention.delete(event.chatId)
      }
      await appendFile(filePath, payload, "utf8")
      this.applyEvent(event)
    })
    return this.writeChain
  }

  private readonly openingHistory = new Map<string, Promise<void>>()

  async openChatHistory(chatId: string) {
    const chat = this.state.chatsById.get(chatId)
    if (chat && !chat.deletedAt && /^[a-zA-Z0-9_-]+$/.test(chatId)) {
      let opening = this.openingHistory.get(chatId)
      if (!opening) {
        // The pager can still decode packed lines if a rewrite is unsafe.
        opening = this.restoreHistory(chatId).catch(() => {}).finally(() => this.openingHistory.delete(chatId))
        this.openingHistory.set(chatId, opening)
      }
      await opening
    }
  }

  private async restoreHistory(id: string) {
    const file = this.transcriptPath(id)
    await this.waitForPendingWrites()
    const previous = await historyState(file)
    const openedAt = Date.now()
    const packed = previous?.packed ?? await hasPackedHistory(file)
    await setHistoryState(file, { openedAt, packed })
    if (!packed) return
    const restored = await optimizeHistory(file, replace => this.replaceHistory(id, replace), false, () => false, true)
    if (restored) await setHistoryState(file, { openedAt, packed: false })
  }

  private replaceHistory(id: string, replace: () => Promise<number>) {
    const run = this.writeChain.then(async () => {
      const result = await replace()
      if (result) this.transcriptRevisions.set(id, createTranscriptRevision())
      return result
    })
    this.writeChain = run.then(() => {}, () => {})
    return run
  }

  *inactiveHistoryIds(days: number) {
    const cutoff = Date.now() - days * 86400000
    for (const chat of this.state.chatsById.values()) {
      if (chat.updatedAt <= cutoff) yield chat.id
    }
  }

  async saveHistorySpace(days: number, preview: boolean, busy: () => boolean, allowed?: Set<string>) {
    const cutoff = Date.now() - days * 86400000
    const ids: string[] = []
    let bytes = 0, skipped = 0
    const candidates = allowed ?? this.inactiveHistoryIds(days)
    for (const key of candidates) {
      const chat = this.state.chatsById.get(key)
      if (!chat) continue
      const { id, updatedAt } = chat
      if (!(updatedAt <= cutoff) || !/^[a-zA-Z0-9_-]+$/.test(id)) continue
      if (busy()) break
      try {
        const file = this.transcriptPath(id)
        const state = await historyState(file)
        if (state && state.openedAt > cutoff) continue
        const interrupted = () => busy() || this.openingHistory.has(id)
        const saved = await optimizeHistory(file, replace => this.replaceHistory(id, async () => {
          if (interrupted() || this.state.chatsById.get(id)?.updatedAt !== updatedAt) return 0
          const latest = await historyState(file)
          if (interrupted() || (latest && latest.openedAt > cutoff)) return 0
          // Mark first so even a crash after rename leaves a restorable transcript.
          await setHistoryState(file, { openedAt: latest?.openedAt ?? 0, packed: true })
          return replace()
        }), preview, interrupted)
        if (saved) { ids.push(id); bytes += saved }
      } catch { skipped++ }
    }
    return { bytes, ids, skipped }
  }

  private transcriptPath(chatId: string) {
    return path.join(this.transcriptsDir, `${chatId}.jsonl`)
  }

  private getTranscriptRevision(chatId: string) {
    const existing = this.transcriptRevisions.get(chatId)
    if (existing) return existing
    const revision = createTranscriptRevision()
    this.transcriptRevisions.set(chatId, revision)
    return revision
  }

  private async waitForPendingWrites() {
    const pendingWrites = this.writeChain
    await pendingWrites
  }

  private async captureTranscriptEnd(chatId: string, live?: TranscriptEntry[]) {
    let snapshotEnd = 0
    const barrier = this.writeChain.then(async () => {
      snapshotEnd = await this.getTranscriptSize(chatId)
      if (live) live.push(...(this.retention.get(chatId)?.live() ?? []))
    })
    this.writeChain = barrier
    await barrier
    return snapshotEnd
  }

  private async getTranscriptSize(chatId: string) {
    try {
      return (await stat(this.transcriptPath(chatId))).size
    } catch (error) {
      if (
        error
        && typeof error === "object"
        && "code" in error
        && error.code === "ENOENT"
      ) {
        return 0
      }
      throw error
    }
  }

  async openProject(localPath: string, title?: string) {
    const normalized = resolveLocalPath(localPath)
    const existingId = this.state.projectIdsByPath.get(normalized)
    if (existingId) {
      const existing = this.state.projectsById.get(existingId)
      if (existing && !existing.deletedAt) {
        return existing
      }
    }

    const hiddenProject = [...this.state.projectsById.values()]
      .find((project) => project.localPath === normalized && project.deletedAt)
    const projectId = hiddenProject?.id ?? crypto.randomUUID()
    const event: ProjectEvent = {
      v: STORE_VERSION,
      type: "project_opened",
      timestamp: Date.now(),
      projectId,
      localPath: normalized,
      title: title?.trim() || path.basename(normalized) || normalized,
    }
    await this.append(this.projectsLogPath, event)
    return this.state.projectsById.get(projectId)!
  }

  async removeProject(projectId: string) {
    const project = this.getProject(projectId)
    if (!project) {
      throw new Error("Workspace not found")
    }

    const event: ProjectEvent = {
      v: STORE_VERSION,
      type: "project_removed",
      timestamp: Date.now(),
      projectId,
    }
    await this.append(this.projectsLogPath, event)
  }

  async setProjectDescription(projectId: string, value: string, expected: string) {
    const description = workspaceDescription(value)
    const write = this.writeChain.then(async () => {
      const project = this.getProject(projectId)
      if (!project) throw new Error("Workspace not found")
      const current = project.description ?? ""
      if (current === description) return
      if (current !== expected) throw new Error("Introduction changed elsewhere. Reopen to review it.")
      const event: ProjectEvent = { v: STORE_VERSION, type: "project_description_set", timestamp: Date.now(), projectId, description }
      await appendFile(this.projectsLogPath, JSON.stringify(event) + "\n", "utf8")
      this.applyEvent(event)
    })
    this.writeChain = write.catch(() => {})
    return write
  }

  async renameProjectSidebarTitle(projectId: string, title: string) {
    const trimmed = title.trim()
    const project = this.getProject(projectId)
    if (!project) {
      throw new Error("Workspace not found")
    }
    const nextTitle = trimmed || null
    if ((project.sidebarTitle ?? null) === nextTitle) return

    const event: ProjectEvent = {
      v: STORE_VERSION,
      type: "project_sidebar_renamed",
      timestamp: Date.now(),
      projectId,
      title: nextTitle,
    }
    await this.append(this.projectsLogPath, event)
  }

  async setSidebarProjectOrder(projectIds: string[]) {
    const validProjectIds = projectIds.filter((projectId) => {
      const project = this.state.projectsById.get(projectId)
      return Boolean(project && !project.deletedAt)
    })

    const uniqueProjectIds = [...new Set(validProjectIds)]
    const current = this.sidebarProjectOrder
    if (
      uniqueProjectIds.length === current.length
      && uniqueProjectIds.every((projectId, index) => current[index] === projectId)
    ) {
      return
    }

    this.writeChain = this.writeChain.then(async () => {
      await this.writeSidebarProjectOrderFile(uniqueProjectIds)
      this.sidebarProjectOrder = [...uniqueProjectIds]
    })
    return this.writeChain
  }

  async createChat(projectId: string) {
    const project = this.state.projectsById.get(projectId)
    if (!project || project.deletedAt) {
      throw new Error("Workspace not found")
    }
    const chatId = crypto.randomUUID()
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_created",
      timestamp: Date.now(),
      chatId,
      projectId,
      title: "New Chat",
      ...(this.statisticsEpoch() ? { statisticsEpoch: this.statisticsEpoch()! } : {}),
    }
    await this.append(this.chatsLogPath, event)
    return this.state.chatsById.get(chatId)!
  }

  async forkChat(sourceChatId: string) {
    const sourceChat = this.requireChat(sourceChatId)
    if (isAddonProvider(sourceChat.provider)) throw new Error("Forking add-on sessions is not supported by this integration yet.")
    const sourceSessionToken = sourceChat.sessionToken ?? sourceChat.pendingForkSessionToken ?? null
    if (!sourceChat.provider || !sourceSessionToken) {
      throw new Error("Chat cannot be forked")
    }

    const chatId = crypto.randomUUID()
    const createdAt = Date.now()
    // Idle forks copy the full transcript. Its DSH fold is the checkpoint
    // for that same prefix, including any observations awaiting a batch.
    this.foldStatisticsInputs()
    const inherited = this.shouldCollectStatistics(sourceChatId) && sourceChat.statisticsState
      ? structuredClone(sourceChat.statisticsState) : undefined
    const createEvent: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_created",
      statisticsScope: "fork",
      ...(this.statisticsEpoch() ? { statisticsEpoch: this.statisticsEpoch()! } : {}),
      timestamp: createdAt,
      chatId,
      projectId: sourceChat.projectId,
      title: getForkedChatTitle(sourceChat.title),
    }
    await this.append(this.chatsLogPath, createEvent)
    if (inherited && this.shouldCollectStatistics(chatId) && this.shouldCollectStatistics(sourceChatId)) {
      this.requireChat(chatId).statisticsState = { ...inherited, scope: "fork" }
      this.statisticsDirty.add(chatId)
      await this.flushStatistics()
      if (this.statisticsDirty.has(chatId)) await this.flushStatistics()
      await this.statisticsWriteChain
    }
    if (sourceChat.lastTurnPreferences) {
      await this.setChatTurnPreferences(chatId, sourceChat.lastTurnPreferences)
    } else {
      await this.setChatProvider(chatId, sourceChat.provider)
    }
    await this.setPlanMode(chatId, sourceChat.planMode)
    await this.setPendingForkSessionToken(chatId, sourceSessionToken)
    if (sourceChat.provider === "codex") {
      await this.setCodexTransport(chatId, sourceChat.codexTransport ?? "exec")
    }

    await this.waitForPendingWrites()
    const legacyEntries = this.legacyMessagesByChatId.get(sourceChatId)
    const sourceSize = legacyEntries
      ? legacyEntries.length
      : await this.getTranscriptSize(sourceChatId)
    if (sourceSize > 0) {
      const transcriptPath = this.transcriptPath(chatId)
      const tempPath = `${transcriptPath}.tmp-${crypto.randomUUID()}`
      this.writeChain = this.writeChain.then(async () => {
        await mkdir(this.transcriptsDir, { recursive: true })
        try {
          if (legacyEntries) {
            const payload = legacyEntries.map((entry) => JSON.stringify(entry)).join("\n")
            await writeFile(tempPath, `${payload}\n`, "utf8")
          } else {
            await copyFile(this.transcriptPath(sourceChatId), tempPath)
          }
          await rename(tempPath, transcriptPath)
        } catch (error) {
          await rm(tempPath, { force: true })
          throw error
        }
        const chat = this.state.chatsById.get(chatId)
        if (chat) {
          chat.hasMessages = true
          chat.updatedAt = Math.max(chat.updatedAt, createdAt)
        }
        await this.persistTranscriptMetadata(chatId, await this.getTranscriptSize(chatId))
      })
      await this.writeChain
    }

    return this.state.chatsById.get(chatId)!
  }

  async setChatPinned(chatId: string, pinned: boolean) {
    this.requireChat(chatId)
    if (typeof pinned !== "boolean") throw new Error("Invalid pinned value")
    await this.append(this.chatsLogPath, {
      v: STORE_VERSION, type: "chat_pin_set", timestamp: Date.now(), chatId, pinned,
    })
  }

  async renameChat(chatId: string, title: string) {
    const trimmed = title.trim()
    if (!trimmed) return
    const chat = this.requireChat(chatId)
    if (chat.title === trimmed) return
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_renamed",
      timestamp: Date.now(),
      chatId,
      title: trimmed,
    }
    await this.append(this.chatsLogPath, event)
  }

  async deleteChat(chatId: string) {
    this.requireChat(chatId)
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_deleted",
      timestamp: Date.now(),
      chatId,
    }
    await this.append(this.chatsLogPath, event)
    this.transcriptRevisions.delete(chatId)
  }

  /**
   * Append one answer-journal record. Serialized on the same write chain as
   * every other store write, so a restart replays it in submission order.
   */
  async recordAsyncQuestionResponse(response: AsyncQuestionResponse) {
    const event: AsyncQuestionEvent = {
      v: STORE_VERSION,
      type: "async_question_response_recorded",
      timestamp: response.updatedAt,
      response,
    }
    await this.append(this.asyncResponsesLogPath, event)
  }

  getAsyncQuestionResponse(chatId: string, questionKey: string): AsyncQuestionResponse | null {
    return this.asyncQuestionResponsesByChatId.get(chatId)?.get(questionKey) ?? null
  }

  getAsyncQuestionResponseBySubmission(chatId: string, submissionId: string): AsyncQuestionResponse | null {
    return this.asyncQuestionSubmissionsByChatId.get(chatId)?.get(submissionId) ?? null
  }

  listAsyncQuestionResponses(chatId: string): AsyncQuestionResponse[] {
    const byKey = this.asyncQuestionResponsesByChatId.get(chatId)
    return byKey ? [...byKey.values()] : []
  }

  async archiveChat(chatId: string) {
    this.requireChat(chatId)
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_archived",
      timestamp: Date.now(),
      chatId,
    }
    await this.append(this.chatsLogPath, event)
  }

  async unarchiveChat(chatId: string) {
    this.requireChat(chatId)
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_unarchived",
      timestamp: Date.now(),
      chatId,
    }
    await this.append(this.chatsLogPath, event)
  }

  async pruneStaleEmptyChats(args?: {
    now?: number
    maxAgeMs?: number
    activeChatIds?: Iterable<string>
    protectedChatIds?: Iterable<string>
  }) {
    const now = args?.now ?? Date.now()
    const maxAgeMs = args?.maxAgeMs ?? STALE_EMPTY_CHAT_MAX_AGE_MS
    const protectedChatIds = new Set([
      ...(args?.activeChatIds ?? []),
      ...(args?.protectedChatIds ?? []),
    ])
    const prunedChatIds: string[] = []

    for (const chat of this.state.chatsById.values()) {
      if (chat.deletedAt || chat.archivedAt || chat.pinned || protectedChatIds.has(chat.id)) continue
      if (now - chat.createdAt < maxAgeMs) continue
      if (chat.hasMessages) continue
      if (await this.hasMessages(chat.id)) {
        chat.hasMessages = true
        continue
      }

      const event: ChatEvent = {
        v: STORE_VERSION,
        type: "chat_deleted",
        timestamp: now,
        chatId: chat.id,
      }
      await this.append(this.chatsLogPath, event)

      const transcriptPath = this.transcriptPath(chat.id)
      await rm(transcriptPath, { force: true })
      this.transcriptRevisions.delete(chat.id)

      prunedChatIds.push(chat.id)
    }

    return prunedChatIds
  }

  async setChatProvider(chatId: string, provider: AgentProvider) {
    const chat = this.requireChat(chatId)
    if (chat.provider === provider) return
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_provider_set",
      timestamp: Date.now(),
      chatId,
      provider,
    }
    await this.append(this.chatsLogPath, event)
  }

  async setChatTurnPreferences(chatId: string, preferences: ChatTurnPreferences) {
    const chat = this.requireChat(chatId)
    if (chat.provider === preferences.provider && sameChatTurnPreferences(chat.lastTurnPreferences, preferences)) return
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_turn_preferences_set",
      timestamp: Date.now(),
      chatId,
      preferences: cloneChatTurnPreferences(preferences),
    }
    await this.append(this.chatsLogPath, event)
  }

  async setPlanMode(chatId: string, planMode: boolean) {
    const chat = this.requireChat(chatId)
    if (chat.planMode === planMode) return
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_plan_mode_set",
      timestamp: Date.now(),
      chatId,
      planMode,
    }
    await this.append(this.chatsLogPath, event)
  }

  async setChatReadState(chatId: string, unread: boolean) {
    const chat = this.requireChat(chatId)
    if (chat.unread === unread) return
    const event: ChatEvent = {
      v: STORE_VERSION,
      type: "chat_read_state_set",
      timestamp: Date.now(),
      chatId,
      unread,
    }
    await this.append(this.chatsLogPath, event)
  }

  /** Settings changes invalidate queued work before a new enrollment window can start. */
  syncStatisticsSettings() {
    const epoch = this.statisticsEpoch()
    if (epoch === this.statisticsWindow) return
    this.statisticsWindow = epoch
    this.statisticsInputs = []
    this.statisticsInputBytes = 0
    this.statisticsDirty.clear()
    this.statisticsUnpublished.clear()
    this.statisticsStopped.clear()
    if (this.statisticsTimer) clearTimeout(this.statisticsTimer)
    if (this.statisticsPublishTimer) clearTimeout(this.statisticsPublishTimer)
    this.statisticsTimer = this.statisticsPublishTimer = null
  }

  setStatisticsListener(listener: ((chatId: string) => void) | null) {
    this.statisticsListener = listener
  }

  getPublishedStatistics(chatId: string) {
    return this.publishedStatistics.has(chatId)
      ? this.publishedStatistics.get(chatId)!
      : this.requireChat(chatId).statisticsState?.snapshot ?? null
  }

  shouldCollectStatistics(chatId: string) {
    const epoch = this.statisticsEpoch()
    const chat = this.requireChat(chatId)
    return epoch !== null && !chat.deletedAt && chat.statisticsEpoch === epoch && !chat.statisticsState?.snapshot.incomplete && !this.statisticsStopped.has(chatId)
  }

  /** Response consumption only enqueues; it never waits for statistics I/O. */
  enqueueStatistics(chatId: string, input: StatisticsInput) {
    this.syncStatisticsSettings()
    if (!this.shouldCollectStatistics(chatId)) return
    if (!this.publishedStatistics.has(chatId)) this.publishedStatistics.set(chatId, this.requireChat(chatId).statisticsState?.snapshot ?? null)
    let bytes: number
    try { bytes = JSON.stringify(input).length * 2 }
    catch { this.stopStatistics(chatId, "invalid statistics observation"); return }
    if (this.statisticsInputs.length >= 4096 || this.statisticsInputBytes + bytes > 4 * 1024 * 1024) {
      this.stopStatistics(chatId, "pending statistics limit exceeded")
      return
    }
    this.statisticsInputs.push({ chatId, epoch: this.statisticsEpoch()!, input })
    this.statisticsInputBytes += bytes
    if (!this.statisticsTimer) {
      this.scheduleStatisticsFlush()
    }
    if (!this.statisticsPublishTimer) {
      this.statisticsPublishTimer = setTimeout(() => {
        this.statisticsPublishTimer = null
        this.foldStatisticsInputs()
        for (const id of [...this.statisticsUnpublished]) this.publishStatistics(id)
      }, 10_000)
      this.statisticsPublishTimer.unref?.()
    }
  }

  private scheduleStatisticsFlush() {
    if (this.statisticsTimer) return
    this.statisticsTimer = setTimeout(() => {
      this.statisticsTimer = null
      void this.flushStatistics()
    }, 1000)
    this.statisticsTimer.unref?.()
  }

  private stopStatistics(chatId: string, reason: string) {
    this.statisticsStopped.add(chatId)
    this.statisticsInputs = this.statisticsInputs.filter(item => item.chatId !== chatId)
    this.statisticsInputBytes = this.statisticsInputs.reduce((sum, item) => sum + JSON.stringify(item.input).length * 2, 0)
    const chat = this.state.chatsById.get(chatId)
    if (chat && !chat.deletedAt) {
      const previous = chat.statisticsState ?? { ...createForkSessionStatistics(), scope: undefined }
      chat.statisticsState = { ...previous, snapshot: { ...previous.snapshot, incomplete: true } }
      this.statisticsDirty.add(chatId)
      this.statisticsUnpublished.add(chatId)
      this.publishStatistics(chatId)
      if (!this.statisticsWriting) this.scheduleStatisticsFlush()
    }
    console.warn(`${LOG_PREFIX} Debug statistics stopped: ${reason}`)
  }

  private foldStatisticsInputs() {
    this.syncStatisticsSettings()
    const inputs = this.statisticsInputs
    this.statisticsInputs = []
    this.statisticsInputBytes = 0
    for (const { chatId, epoch, input } of inputs) {
      const chat = this.state.chatsById.get(chatId)
      if (!chat || chat.deletedAt || epoch !== this.statisticsEpoch() || !this.shouldCollectStatistics(chatId)) continue
      try {
        const state = updateSessionStatistics(chat.statisticsState, input)
        if (!chat.statisticsState && !("native" in input) && !input.nativeTokenUsage && (chat.lastTurnOutcome !== null || chat.pendingForkSessionToken)) state.snapshot.recordedSince = Date.now()
        chat.statisticsState = state
        this.statisticsDirty.add(chatId)
        this.statisticsUnpublished.add(chatId)
      } catch {
        this.stopStatistics(chatId, "invalid statistics observation")
      }
    }
  }

  private publishStatistics(chatId: string) {
    if (!this.statisticsUnpublished.delete(chatId)) return
    const chat = this.state.chatsById.get(chatId)
    if (!chat || chat.deletedAt) return
    this.publishedStatistics.set(chatId, chat.statisticsState?.snapshot ?? null)
    this.statisticsListener?.(chatId)
  }

  /** One append per batch, on a queue independent of transcript/turn writes. */
  async flushStatistics() {
    this.foldStatisticsInputs()
    if (this.statisticsWriting) return this.statisticsWriteChain
    if (!this.statisticsDirty.size) return
    const epoch = this.statisticsEpoch()
    const ids = [...this.statisticsDirty]
    this.statisticsDirty.clear()
    const events = ids.flatMap(chatId => {
      const chat = this.state.chatsById.get(chatId)
      return chat && !chat.deletedAt && chat.statisticsState ? [{ v: STORE_VERSION, type: "chat_statistics_set" as const, timestamp: Date.now(), chatId, statisticsState: chat.statisticsState }] : []
    })
    this.statisticsWriting = true
    this.statisticsWriteChain = this.statisticsWriteChain.then(async () => {
      if (epoch === null || epoch !== this.statisticsEpoch()) return
      await this.appendStatistics(events.map(event => JSON.stringify(event) + "\n").join(""))
    }).catch(() => {
      if (epoch !== this.statisticsEpoch()) return
      for (const id of ids) this.stopStatistics(id, "statistics storage unavailable")
      // Avoid unbounded retries. The transcript write queue remains healthy.
      for (const id of ids) this.statisticsDirty.delete(id)
    }).finally(() => {
      this.statisticsWriting = false
      if (this.statisticsDirty.size) this.scheduleStatisticsFlush()
    })
    return this.statisticsWriteChain
  }

  private appendStatistics(payload: string) {
    return appendFile(this.statisticsLogPath, payload, "utf8")
  }

  /** Explicit durable API for recovery/import callers; streaming uses enqueueStatistics. */
  async recordStatistics(chatId: string, input: StatisticsInput) {
    this.enqueueStatistics(chatId, input)
    await this.flushStatistics()
    if (this.statisticsDirty.has(chatId)) await this.flushStatistics()
    await this.statisticsWriteChain
  }

  /** Publish the final view immediately without waiting for disk. */
  private completeStatistics(chatId: string) {
    this.foldStatisticsInputs()
    this.publishStatistics(chatId)
    void this.flushStatistics()
  }

  private async writeTranscriptRows(chatId: string, rows: TranscriptEntry[]) {
    if (!rows.length) return 0
    const payload = rows.map(row => JSON.stringify(row) + "\n").join("")
    await mkdir(this.transcriptsDir, { recursive: true })
    await appendFile(this.transcriptPath(chatId), payload, "utf8")
    return Buffer.byteLength(payload)
  }

  async appendMessage(chatId: string, entry: TranscriptEntry, runId?: string) {
    this.requireChat(chatId)
    const queuedAt = performance.now()
    this.writeChain = this.writeChain.then(async () => {
      const startedAt = performance.now()
      const queueDelayMs = Number((startedAt - queuedAt).toFixed(1))
      const beforeAppendAt = performance.now()
      const retention = this.retention.get(chatId) ?? new TranscriptRetention()
      this.retention.set(chatId, retention)
      const payloadBytes = await this.writeTranscriptRows(chatId, retention.accept(entry))
      const afterAppendAt = performance.now()
      this.applyMessageMetadata(chatId, entry)
      this.onTranscriptAppend?.(this.requireChat(chatId).projectId, chatId, entry, runId)
      await this.restoreScheduledChat(chatId, entry)
      if (entry.kind === "user_prompt") {
        await this.persistTranscriptMetadata(chatId, await this.getTranscriptSize(chatId))
      }
      logSendToStartingProfile("event_store.append_message", {
        chatId,
        entryId: entry._id,
        kind: entry.kind,
        payloadBytes,
        queueDelayMs,
        appendMs: Number((afterAppendAt - beforeAppendAt).toFixed(1)),
        totalMs: Number((afterAppendAt - queuedAt).toFixed(1)),
      })
    })
    return this.writeChain
  }

  async enqueueMessage(chatId: string, message: Omit<QueuedChatMessage, "id" | "createdAt"> & Partial<Pick<QueuedChatMessage, "id" | "createdAt">>) {
    this.requireChat(chatId)
    const queuedMessage: QueuedChatMessage = {
      id: message.id ?? crypto.randomUUID(),
      content: message.content,
      attachments: [...(message.attachments ?? [])],
      createdAt: message.createdAt ?? Date.now(),
      provider: message.provider,
      model: message.model,
      modelOptions: message.modelOptions,
      permissionMode: message.permissionMode,
      asyncQuestionSubmissionId: message.asyncQuestionSubmissionId,
      asyncQuestionKey: message.asyncQuestionKey,
      scheduleAccess: message.scheduleAccess,
      workspaceRequestId: message.workspaceRequestId,
    }
    const event: QueuedMessageEvent = {
      v: STORE_VERSION,
      type: "queued_message_enqueued",
      timestamp: queuedMessage.createdAt,
      chatId,
      message: queuedMessage,
    }
    await this.append(this.queuedMessagesLogPath, event)
    return queuedMessage
  }

  async updateQueuedMessage(chatId: string, queuedMessageId: string,
    patch: Extract<QueuedMessageEvent, { type: "queued_message_updated" }>["patch"]) {
    if (!this.getQueuedMessage(chatId, queuedMessageId)) throw new Error("Queued message not found")
    await this.append(this.queuedMessagesLogPath, {
      v: STORE_VERSION, type: "queued_message_updated", timestamp: Date.now(), chatId, queuedMessageId, patch,
    })
  }

  async removeQueuedMessage(chatId: string, queuedMessageId: string) {
    this.requireChat(chatId)
    const existing = this.getQueuedMessages(chatId)
    if (!existing.some((entry) => entry.id === queuedMessageId)) {
      throw new Error("Queued message not found")
    }
    const event: QueuedMessageEvent = {
      v: STORE_VERSION,
      type: "queued_message_removed",
      timestamp: Date.now(),
      chatId,
      queuedMessageId,
    }
    await this.append(this.queuedMessagesLogPath, event)
  }

  async recordTurnStarted(chatId: string) {
    this.requireChat(chatId)
    const event: TurnEvent = {
      v: STORE_VERSION,
      type: "turn_started",
      timestamp: Date.now(),
      chatId,
    }
    await this.append(this.turnsLogPath, event)
  }

  async recordTurnFinished(chatId: string) {
    this.finishStatistics(chatId)
    this.requireChat(chatId)
    const event: TurnEvent = {
      v: STORE_VERSION,
      type: "turn_finished",
      timestamp: Date.now(),
      chatId,
    }
    await this.append(this.turnsLogPath, event)
  }

  async recordTurnFailed(chatId: string, error: string) {
    this.finishStatistics(chatId)
    const event: TurnEvent = {
      v: STORE_VERSION,
      type: "turn_failed",
      timestamp: Date.now(),
      chatId,
      error,
    }
    await this.append(this.turnsLogPath, event)
  }

  private finishStatistics(chatId: string) {
    this.foldStatisticsInputs()
    if (!this.shouldCollectStatistics(chatId)) return
    const state = this.requireChat(chatId).statisticsState
    if (state?.runId && (state.stats.openStep || Object.keys(state.stats.pendingCalls).length)) {
      this.enqueueStatistics(chatId, { runId: state.runId, events: [
        ...(state.stats.openStep ? [{ type: "step/end", time: Date.now(), data: { step: state.stats.openStep.step } }] : []),
        { type: "turn/end", time: Date.now(), data: {} },
      ] })
    }
    this.completeStatistics(chatId)
  }

  async recordTurnCancelled(chatId: string) {
    this.finishStatistics(chatId)
    const event: TurnEvent = {
      v: STORE_VERSION,
      type: "turn_cancelled",
      timestamp: Date.now(),
      chatId,
    }
    await this.append(this.turnsLogPath, event)
  }

  async setSessionToken(chatId: string, sessionToken: string | null) {
    const chat = this.requireChat(chatId)
    if (chat.sessionToken === sessionToken) return
    const event: TurnEvent = {
      v: STORE_VERSION,
      type: "session_token_set",
      timestamp: Date.now(),
      chatId,
      sessionToken,
    }
    await this.append(this.turnsLogPath, event)
  }

  async setCodexTransport(chatId: string, codexTransport: "exec" | "app-server") {
    const chat = this.requireChat(chatId)
    if (chat.codexTransport === codexTransport) return
    const event: TurnEvent = {
      v: STORE_VERSION,
      type: "codex_transport_set",
      timestamp: Date.now(),
      chatId,
      codexTransport,
    }
    await this.append(this.turnsLogPath, event)
  }

  async setPendingForkSessionToken(chatId: string, pendingForkSessionToken: string | null) {
    const chat = this.requireChat(chatId)
    if ((chat.pendingForkSessionToken ?? null) === pendingForkSessionToken) return
    const event: TurnEvent = {
      v: STORE_VERSION,
      type: "pending_fork_session_token_set",
      timestamp: Date.now(),
      chatId,
      pendingForkSessionToken,
    }
    await this.append(this.turnsLogPath, event)
  }

  getProject(projectId: string) {
    const project = this.state.projectsById.get(projectId)
    if (!project || project.deletedAt) return null
    return project
  }

  requireChat(chatId: string) {
    const chat = this.state.chatsById.get(chatId)
    if (!chat || chat.deletedAt) {
      throw new Error("Chat not found")
    }
    return chat
  }

  getChat(chatId: string) {
    const chat = this.state.chatsById.get(chatId)
    if (!chat || chat.deletedAt) return null
    return chat
  }

  getSidebarProjectOrder() {
    return [...this.sidebarProjectOrder]
  }

  private getMessagesPageFromEntries(
    entries: TranscriptEntry[],
    limit: number,
    revision: string,
    beforeIndex?: number,
    maxSerializedBytes?: number,
  ): ChatHistoryPage {
    if (entries.length === 0) {
      return { messages: [], hasOlder: false, olderCursor: null, revision }
    }

    const endIndex = beforeIndex === undefined ? entries.length : Math.max(0, Math.min(beforeIndex, entries.length))
    const normalizedLimit = Math.min(
      MAX_HISTORY_PAGE_SIZE,
      Math.max(1, Math.floor(limit)),
    )
    const selection = selectTranscriptWindowFromEntries(entries, endIndex, {
      maxEntries: CHAT_HISTORY_RAW_ENTRY_SAFETY_LIMIT,
      maxVisibleRows: normalizedLimit,
      maxSerializedBytes,
      getSerializedBytes: getHistoricalTransportBudgetBytes,
    })
    return {
      messages: cloneTranscriptEntries(compactHistoricalToolEntries(selection.messages)),
      hasOlder: selection.hasOlder,
      olderCursor: selection.hasOlder ? encodeHistoryCursor(selection.startIndex) : null,
      revision,
    }
  }

  // Appends keep a revision. History replacement and compaction invalidate offsets.
  async transcriptCheckpoint(chatId: string) {
    this.requireChat(chatId)
    const revision = this.getTranscriptRevision(chatId)
    const end = this.legacyMessagesByChatId.has(chatId) ? -1 : await this.captureTranscriptEnd(chatId)
    return { revision, end }
  }

  async *iterateMessages(chatId: string, range?: { start: number; end: number }): AsyncGenerator<TranscriptEntry> {
    this.requireChat(chatId)
    const legacyEntries = this.legacyMessagesByChatId.get(chatId)
    if (legacyEntries) {
      for (const entry of cloneTranscriptEntries(legacyEntries)) {
        yield entry
      }
      return
    }

    const snapshotEnd = range?.end ?? await this.captureTranscriptEnd(chatId)
    if (snapshotEnd <= (range?.start ?? 0)) return
    const input = createReadStream(this.transcriptPath(chatId), {
      encoding: "utf8",
      start: range?.start ?? 0,
      end: snapshotEnd - 1,
    })
    const lines = createInterface({ input, crlfDelay: Infinity })
    try {
      for await (const rawLine of lines) {
        const line = rawLine.trim()
        if (!line) continue
        yield readHistoryRecord(line)
      }
    } catch (error) {
      if (
        error
        && typeof error === "object"
        && "code" in error
        && error.code === "ENOENT"
      ) {
        return
      }
      throw error
    } finally {
      lines.close()
      input.destroy()
    }
  }

  async readAllMessages(chatId: string) {
    const entries: TranscriptEntry[] = []
    for await (const entry of this.iterateMessages(chatId)) {
      entries.push(entry)
    }
    return entries
  }

  async getToolDetails(chatId: string, toolIds: string[]): Promise<ChatToolDetails> {
    this.requireChat(chatId)
    const requested = new Set(toolIds.filter((toolId) => typeof toolId === "string" && toolId).slice(0, 100))
    if (requested.size === 0) return { messages: [] }
    const entries = await this.readAllMessages(chatId)
    return {
      messages: entries.filter((entry) => (
        (entry.kind === "tool_call" && requested.has(entry.tool.toolId))
        || (entry.kind === "tool_result" && requested.has(entry.toolId))
      )),
    }
  }

  async hasMessages(chatId: string) {
    const chat = this.requireChat(chatId)
    if (chat.hasMessages) return true
    const legacyEntries = this.legacyMessagesByChatId.get(chatId)
    if (legacyEntries?.length) return true
    return await this.captureTranscriptEnd(chatId) > 0
  }

  getQueuedMessages(chatId: string) {
    const entries = this.state.queuedMessagesByChatId.get(chatId) ?? []
    return entries.map((entry) => ({
      ...entry,
      attachments: [...entry.attachments],
    }))
  }

  getQueuedMessage(chatId: string, queuedMessageId: string) {
    return this.getQueuedMessages(chatId).find((entry) => entry.id === queuedMessageId) ?? null
  }

  async getRecentMessagesPage(
    chatId: string,
    limit: number,
    maxSerializedBytes?: number,
  ): Promise<ChatHistoryPage> {
    this.requireChat(chatId)
    const revision = this.getTranscriptRevision(chatId)
    if (limit <= 0) {
      return { messages: [], hasOlder: false, olderCursor: null, revision }
    }

    const legacyEntries = this.legacyMessagesByChatId.get(chatId)
    if (legacyEntries) {
      const startedAt = performance.now()
      const page = this.getMessagesPageFromEntries(
        legacyEntries,
        limit,
        revision,
        undefined,
        maxSerializedBytes,
      )
      const serializedBytes = getTranscriptMessagesSerializedBytes(page.messages)
      logSendToStartingProfile("event_store.transcript_recent_page", {
        chatId,
        source: "legacy",
        messageCount: page.messages.length,
        serializedBytes,
        maxSerializedBytes: maxSerializedBytes ?? null,
        budgetExceeded: maxSerializedBytes !== undefined && serializedBytes > maxSerializedBytes,
        elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
      })
      return page
    }

    const live: TranscriptEntry[] = []
    const snapshotEnd = await this.captureTranscriptEnd(chatId, live)
    const startedAt = performance.now()
    const page = await this.transcriptPager.readRecent(
      this.transcriptPath(chatId),
      chatId,
      revision,
      limit,
      snapshotEnd,
      maxSerializedBytes,
    )
    logSendToStartingProfile("event_store.transcript_recent_page", {
      chatId,
      source: "jsonl",
      messageCount: page.messages.length,
      bytesRead: page.bytesRead,
      serializedBytes: page.serializedBytes,
      maxSerializedBytes: maxSerializedBytes ?? null,
      budgetExceeded: page.budgetExceeded,
      toolBoundaryFallback: page.toolBoundaryFallback,
      snapshotBytes: page.snapshotEnd,
      elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
    })
    return {
      messages: [...page.messages, ...cloneTranscriptEntries(live)],
      hasOlder: page.hasOlder,
      olderCursor: page.olderCursor,
      revision: page.revision,
    }
  }

  async getMessagesPageBefore(
    chatId: string,
    beforeCursor: string,
    limit: number,
    maxSerializedBytes?: number,
  ): Promise<ChatHistoryPage> {
    this.requireChat(chatId)
    const revision = this.getTranscriptRevision(chatId)
    if (limit <= 0) {
      return { messages: [], hasOlder: false, olderCursor: null, revision }
    }

    const legacyEntries = this.legacyMessagesByChatId.get(chatId)
    if (legacyEntries && beforeCursor.startsWith("idx:")) {
      const beforeIndex = decodeCursor(beforeCursor)
      return this.getMessagesPageFromEntries(legacyEntries, limit, revision, beforeIndex, maxSerializedBytes)
    }
    if (beforeCursor.startsWith("idx:")) {
      throw new HistoryCursorExpiredError()
    }

    await this.waitForPendingWrites()
    const startedAt = performance.now()
    const page = await this.transcriptPager.readBefore(
      this.transcriptPath(chatId),
      chatId,
      revision,
      beforeCursor,
      limit,
      maxSerializedBytes,
    )
    logSendToStartingProfile("event_store.transcript_older_page", {
      chatId,
      messageCount: page.messages.length,
      bytesRead: page.bytesRead,
      serializedBytes: page.serializedBytes,
      budgetExceeded: page.budgetExceeded,
      toolBoundaryFallback: page.toolBoundaryFallback,
      snapshotBytes: page.snapshotEnd,
      elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
    })
    return {
      messages: page.messages,
      hasOlder: page.hasOlder,
      olderCursor: page.olderCursor,
      revision: page.revision,
    }
  }

  async getRecentChatHistory(chatId: string, recentLimit: number) {
    const page = await this.getRecentMessagesPage(
      chatId,
      recentLimit,
      INITIAL_CHAT_HISTORY_SERIALIZED_BYTE_LIMIT,
    )
    return {
      messages: page.messages,
      history: getHistorySnapshot(page, recentLimit),
    }
  }

  listProjects() {
    return [...this.state.projectsById.values()].filter((project) => !project.deletedAt)
  }

  listChatsByProject(projectId: string) {
    return [...this.state.chatsById.values()]
      .filter((chat) => chat.projectId === projectId && !chat.deletedAt && !chat.archivedAt)
      .sort((a, b) => (b.lastMessageAt ?? b.updatedAt) - (a.lastMessageAt ?? a.updatedAt))
  }

  getChatCount(projectId: string) {
    return this.listChatsByProject(projectId).length
  }

  async getLegacyTranscriptStats(): Promise<LegacyTranscriptStats> {
    const messagesLogSize = await Bun.file(this.messagesLogPath).size
    const sources: LegacyTranscriptStats["sources"] = []
    if (this.snapshotHasLegacyMessages) {
      sources.push("snapshot")
    }
    if (messagesLogSize > 0) {
      sources.push("messages_log")
    }

    let entryCount = 0
    for (const entries of this.legacyMessagesByChatId.values()) {
      entryCount += entries.length
    }

    return {
      hasLegacyData: sources.length > 0 || this.legacyMessagesByChatId.size > 0,
      sources,
      chatCount: this.legacyMessagesByChatId.size,
      entryCount,
    }
  }

  async hasLegacyTranscriptData() {
    return (await this.getLegacyTranscriptStats()).hasLegacyData
  }

  private createSnapshot(): SnapshotFile {
    return {
      v: STORE_VERSION,
      generatedAt: Date.now(),
      projects: this.listProjects().map((project) => ({ ...project })),
      chats: [...this.state.chatsById.values()]
        .filter((chat) => !chat.deletedAt)
        .map((chat) => ({
          ...chat,
          lastTurnPreferences: chat.lastTurnPreferences
            ? cloneChatTurnPreferences(chat.lastTurnPreferences)
            : null,
        })),
      queuedMessages: [...this.state.queuedMessagesByChatId.entries()]
        .map(([chatId, entries]) => ({
          chatId,
          entries: entries.map((entry) => ({
            ...entry,
            attachments: [...entry.attachments],
          })),
        })),
    }
  }

  async compact() {
    this.foldStatisticsInputs()
    const statisticsBarrier = this.statisticsWriteChain
    this.writeChain = Promise.all([this.writeChain, statisticsBarrier]).then(async () => {
      const snapshot = this.createSnapshot()
      const logPaths = this.getEventLogPaths()

      // Archive the log delta before publishing the snapshot. If publishing is
      // interrupted, the current snapshot still uses the live logs; if the new
      // snapshot later proves corrupt, its predecessor and these archives form
      // a complete recovery pair.
      await Promise.all(logPaths.map(([filePath]) => this.copyFileAtomically(filePath, this.archivePath(filePath))))
      if (await Bun.file(this.snapshotPath).exists()) {
        await this.copyFileAtomically(this.snapshotPath, this.snapshotBackupPath)
      }
      await this.writeFileAtomically(this.snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`)
      await Promise.all(logPaths.map(([filePath]) => this.writeFileAtomically(filePath, "")))
    })
    // Statistics appends started during compaction wait until log rotation completes.
    this.statisticsWriteChain = this.writeChain.catch(() => {})
    return this.writeChain
  }

  async closeStatistics() {
    this.foldStatisticsInputs()
    await this.statisticsWriteChain
    await this.flushStatistics()
    if (this.statisticsTimer) clearTimeout(this.statisticsTimer)
    if (this.statisticsPublishTimer) clearTimeout(this.statisticsPublishTimer)
    this.statisticsTimer = this.statisticsPublishTimer = null
    this.statisticsListener = null
  }

  private getEventLogPaths(): Array<[string, number]> {
    return [
      [this.projectsLogPath, 0],
      [this.chatsLogPath, 1],
      [this.messagesLogPath, 2],
      [this.queuedMessagesLogPath, 3],
      [this.turnsLogPath, 4],
      [this.asyncResponsesLogPath, 5],
      [this.statisticsLogPath, 6],
    ]
  }

  private archivePath(filePath: string) {
    return `${filePath}.bak`
  }

  private async shouldReplayCurrentLog(filePath: string, archivePath: string) {
    const [current, archive] = [Bun.file(filePath), Bun.file(archivePath)]
    if (!(await archive.exists()) || (await current.size) !== (await archive.size)) {
      return true
    }
    return (await current.text()) !== (await archive.text())
  }

  private async writeFileAtomically(filePath: string, content: string) {
    const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.tmp-${crypto.randomUUID()}`)
    try {
      await writeFile(tempPath, content, "utf8")
      await rename(tempPath, filePath)
    } finally {
      await rm(tempPath, { force: true })
    }
  }

  private async copyFileAtomically(sourcePath: string, targetPath: string) {
    const tempPath = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.tmp-${crypto.randomUUID()}`)
    try {
      await copyFile(sourcePath, tempPath)
      await rename(tempPath, targetPath)
    } finally {
      await rm(tempPath, { force: true })
    }
  }

  async migrateLegacyTranscripts(onProgress?: (message: string) => void) {
    const stats = await this.getLegacyTranscriptStats()
    if (!stats.hasLegacyData) return false

    const sourceSummary = stats.sources.map((source) => source === "messages_log" ? "messages.jsonl" : "snapshot.json").join(", ")
    onProgress?.(`${LOG_PREFIX} transcript migration detected: ${stats.chatCount} chats, ${stats.entryCount} entries from ${sourceSummary}`)

    const messageSets = [...this.legacyMessagesByChatId.entries()]
    onProgress?.(`${LOG_PREFIX} transcript migration: writing ${messageSets.length} per-chat transcript files`)

    await mkdir(this.transcriptsDir, { recursive: true })
    const logEveryChat = messageSets.length <= 10
    for (let index = 0; index < messageSets.length; index += 1) {
      const [chatId, entries] = messageSets[index]
      const transcriptPath = this.transcriptPath(chatId)
      const tempPath = `${transcriptPath}.tmp`
      const payload = entries.map((entry) => JSON.stringify(entry)).join("\n")
      await writeFile(tempPath, payload ? `${payload}\n` : "", "utf8")
      await rename(tempPath, transcriptPath)
      if (logEveryChat || (index + 1) % 25 === 0 || index === messageSets.length - 1) {
        onProgress?.(`${LOG_PREFIX} transcript migration: ${index + 1}/${messageSets.length} chats`)
      }
    }

    this.clearLegacyTranscriptState()
    await this.compact()
    this.transcriptRevisions.clear()
    onProgress?.(`${LOG_PREFIX} transcript migration complete`)
    return true
  }

  private async shouldCompact() {
    const sizes = await Promise.all([
      Bun.file(this.projectsLogPath).size,
      Bun.file(this.chatsLogPath).size,
      Bun.file(this.statisticsLogPath).size,
      Bun.file(this.messagesLogPath).size,
      Bun.file(this.queuedMessagesLogPath).size,
      Bun.file(this.turnsLogPath).size,
    ])
    return sizes.reduce((total, size) => total + size, 0) >= COMPACTION_THRESHOLD_BYTES
  }
}
