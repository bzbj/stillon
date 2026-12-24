import type { AgentProvider, AsyncQuestionResponse, ChatTurnPreferences, CodexTransport, ProjectSummary, QueuedChatMessage, TranscriptEntry } from "../shared/types"

export interface ProjectRecord extends ProjectSummary {
  sidebarTitle?: string
  description?: string
  deletedAt?: number
}

export interface ChatRecord {
  id: string
  projectId: string
  title: string
  createdAt: number
  updatedAt: number
  deletedAt?: number
  pinned?: boolean
  archivedAt?: number
  unread: boolean
  provider: AgentProvider | null
  lastTurnPreferences?: ChatTurnPreferences | null
  planMode: boolean
  sessionToken: string | null
  codexTransport?: CodexTransport | null
  pendingForkSessionToken?: string | null
  hasMessages?: boolean
  lastMessageAt?: number
  /** Bytes already reflected in the persisted transcript metadata. */
  transcriptMetadataOffset?: number
  /** Matches only the debug window in which this session was created. */
  statisticsEpoch?: string
  statisticsState?: import("../shared/session-statistics").StatisticsRecord
  lastTurnOutcome: "success" | "failed" | "cancelled" | null
}

export interface StoreState {
  projectsById: Map<string, ProjectRecord>
  projectIdsByPath: Map<string, string>
  chatsById: Map<string, ChatRecord>
  queuedMessagesByChatId: Map<string, QueuedChatMessage[]>
}

export interface SnapshotFile {
  v: 2
  generatedAt: number
  projects: ProjectRecord[]
  chats: ChatRecord[]
  sidebarProjectOrder?: string[]
  queuedMessages?: Array<{ chatId: string; entries: QueuedChatMessage[] }>
  messages?: Array<{ chatId: string; entries: TranscriptEntry[] }>
}

export type ProjectEvent = {
  v: 2
  type: "project_opened"
  timestamp: number
  projectId: string
  localPath: string
  title: string
} | {
  v: 2
  type: "project_sidebar_renamed"
  timestamp: number
  projectId: string
  title: string | null
} | {
  v: 2
  type: "project_description_set"
  timestamp: number
  projectId: string
  description: string
} | {
  v: 2
  type: "project_removed"
  timestamp: number
  projectId: string
}

export type ChatEvent =
  | { v: 2; type: "chat_statistics_set"; timestamp: number; chatId: string; statisticsState: import("../shared/session-statistics").StatisticsRecord }
  | {
      v: 2
      type: "chat_transcript_metadata_set"
      timestamp: number
      chatId: string
      hasMessages: boolean
      lastMessageAt?: number
      transcriptMetadataOffset: number
    }
  | {
      v: 2
      type: "chat_created"
      statisticsEpoch?: string
      statisticsScope?: "fork"
      timestamp: number
      chatId: string
      projectId: string
      title: string
    }
  | {
      v: 2
      type: "chat_pin_set"
      timestamp: number
      chatId: string
      pinned: boolean
    }
  | {
      v: 2
      type: "chat_renamed"
      timestamp: number
      chatId: string
      title: string
    }
  | {
      v: 2
      type: "chat_deleted"
      timestamp: number
      chatId: string
    }
  | {
      v: 2
      type: "chat_archived"
      timestamp: number
      chatId: string
    }
  | {
      v: 2
      type: "chat_unarchived"
      timestamp: number
      chatId: string
    }
  | {
      v: 2
      type: "chat_provider_set"
      timestamp: number
      chatId: string
      provider: AgentProvider
    }
  | {
      v: 2
      type: "chat_turn_preferences_set"
      timestamp: number
      chatId: string
      preferences: ChatTurnPreferences
    }
  | {
      v: 2
      type: "chat_plan_mode_set"
      timestamp: number
      chatId: string
      planMode: boolean
    }
  | {
      v: 2
      type: "chat_read_state_set"
      timestamp: number
      chatId: string
      unread: boolean
    }

export type MessageEvent = {
  v: 2
  type: "message_appended"
  timestamp: number
  chatId: string
  entry: TranscriptEntry
}

export type QueuedMessageEvent =
  | {
      v: 2
      type: "queued_message_updated"
      timestamp: number
      chatId: string
      queuedMessageId: string
      patch: { deliveryUnconfirmed?: boolean; content?: string; move?: "up" | "down"; targetId?: string }
    }
  | {
      v: 2
      type: "queued_message_enqueued"
      timestamp: number
      chatId: string
      message: QueuedChatMessage
    }
  | {
      v: 2
      type: "queued_message_removed"
      timestamp: number
      chatId: string
      queuedMessageId: string
    }

export type TurnEvent =
  | {
      v: 2
      type: "turn_started"
      timestamp: number
      chatId: string
    }
  | {
      v: 2
      type: "turn_finished"
      timestamp: number
      chatId: string
    }
  | {
      v: 2
      type: "turn_failed"
      timestamp: number
      chatId: string
      error: string
    }
  | {
      v: 2
      type: "turn_cancelled"
      timestamp: number
      chatId: string
    }
  | {
      v: 2
      type: "session_token_set"
      timestamp: number
      chatId: string
      sessionToken: string | null
    }
  | {
      v: 2
      type: "codex_transport_set"
      timestamp: number
      chatId: string
      codexTransport: CodexTransport
    }
  | {
      v: 2
      type: "pending_fork_session_token_set"
      timestamp: number
      chatId: string
      pendingForkSessionToken: string | null
    }

/**
 * An answer-journal record. Kept in its own append-only log so older builds,
 * which never learned this event type, can still read chats and snapshots.
 */
export type AsyncQuestionEvent = {
  v: 2
  type: "async_question_response_recorded"
  timestamp: number
  response: AsyncQuestionResponse
}

export type StoreEvent = ProjectEvent | ChatEvent | MessageEvent | QueuedMessageEvent | TurnEvent | AsyncQuestionEvent

export function createEmptyState(): StoreState {
  return {
    projectsById: new Map(),
    projectIdsByPath: new Map(),
    chatsById: new Map(),
    queuedMessagesByChatId: new Map(),
  }
}

export function cloneTranscriptEntries(entries: TranscriptEntry[]): TranscriptEntry[] {
  return entries.map((entry) => ({ ...entry }))
}
