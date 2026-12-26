import type { ClaudeModelPolicySnapshot, ClaudeModelSelection } from "./claude-model-policy"
import type { ChatDelta, ChatStreamStamp } from "./chat-stream"
import type { CodexModelPolicySnapshot, CodexModelSelection } from "./codex-model-policy"
import type {
  AppSettingsSnapshot,
  AppSettingsPatch,
  AgentProvider,
  AgentPermissionMode,
  AsyncQuestionAnswerInput,
  AsyncQuestionDeliveryStatus,
  ChatAttachment,
  ChatHistoryPage,
  ChatSnapshot,
  KeybindingsSnapshot,
  LlmProviderSnapshot,
  LocalProjectsSnapshot,
  ModelOptions,
  SidebarData,
  SidebarView,
  StandaloneTranscriptAttachmentMode,
  StandaloneTranscriptExportResult,
  EditorPreset,
} from "./types"

export type { EditorPreset }

export interface AsyncQuestionAnswerResult {
  questionKey: string
  submissionId: string
  status: AsyncQuestionDeliveryStatus
  answers: AsyncQuestionAnswerInput[]
  error?: string | null
  localMessageId?: string | null
  providerTurnId?: string | null
  /** True when this submissionId was already recorded and nothing new was sent. */
  duplicate?: boolean
}

export interface EditorOpenSettings {
  /** Retained for old clients; executable templates are never used for opening files. */
  preset: EditorPreset
  commandTemplate: string
}

export interface LocalHttpServerInfo {
  title: string
  address: string
  port: number
  status: number
  ownerPath?: string
  processName?: string
  sameProject?: boolean
}

export interface LocalDirectoryEntry {
  name: string
  path: string
}

export interface LocalDirectoryListResult {
  path: string
  parentPath: string | null
  entries: LocalDirectoryEntry[]
}

export interface ResolvedLocalPath {
  path: string
  separator: "/" | "\\"
}

export interface SourceUpgradePromptResult {
  prompt: string
}

export interface ManagedUpdateStatus {
  autoDownload?: boolean
  availableTag?: string
  runningVersion?: string
  immediateInstall?: boolean
  deferredInstall?: boolean
  downloadPercent?: number
  enabled: boolean
  channel?: "source" | "package"
  platform?: "darwin" | "win32"
  architecture?: "x64" | "arm64"
  phase?: string
  targetTag?: string
  prepareOnly?: boolean
  busy?: boolean
  message?: string
}

export interface ProjectQuickAction {
  id: string
  label: string
  command: string
}

export type SubscriptionTopic =
  | { type: "project-schedules"; projectId: string }
  | { type: "sidebar"; compactVersion?: 1; view?: SidebarView }
  | { type: "local-projects" }
  | { type: "keybindings" }
  | { type: "app-settings" }
  | { type: "codex-model-policy" }
  | { type: "claude-model-policy" }
  | { type: "chat"; chatId: string; recentLimit?: number; streamVersion?: 1; streamId?: string; workspaceEvents?: 1 }
  | { type: "terminal"; terminalId: string }

export interface TerminalSnapshot {
  terminalId: string
  title: string
  cwd: string
  shell: string
  cols: number
  rows: number
  scrollback: number
  serializedState: string
  status: "running" | "exited"
  exitCode: number | null
  signal?: number
}

export type WorkspaceChange = { type: "workspace.changed" }

export type TerminalEvent =
  | { type: "terminal.output"; terminalId: string; data: string }
  | { type: "terminal.exit"; terminalId: string; exitCode: number; signal?: number }

export type ClientCommand =
  | { type: "project.open"; localPath: string }
  | { type: "project.create"; localPath: string; title: string }
  | { type: "project.publishIntroduction"; projectId: string; description: string; expected: string }
  | { type: "project.rename"; projectId: string; title: string }
  | { type: "project.remove"; projectId: string }
  | { type: "filesystem.listDirectories"; localPath?: string }
  | { type: "filesystem.resolvePath"; localPath: string }
  | { type: "sidebar.reorderProjectGroups"; projectIds: string[] }
  | { type: "system.ping" }
  | { type: "browser.listLocalHttpServers"; projectId?: string }
  | { type: "browser.killLocalHttpServer"; port: number }
  | { type: "project.readQuickActions"; projectId: string }
  | { type: "project.writeQuickActions"; projectId: string; quickActions: ProjectQuickAction[] }
  | { type: "settings.readKeybindings" }
  | { type: "settings.writeKeybindings"; bindings: KeybindingsSnapshot["bindings"] }
  | { type: "settings.readClaudeModelPolicy" }
  | { type: "settings.discoverClaudeModels" }
  | { type: "settings.applyClaudeModelSelection"; selection: ClaudeModelSelection }
  | { type: "settings.readAppSettings" }
  | { type: "settings.readCodexModelPolicy" }
  | { type: "settings.syncCodexModels"; force?: boolean }
  | { type: "settings.refreshCodexModelPolicy" }
  | { type: "settings.discoverCodexModels" }
  | { type: "settings.applyCodexModelSelection"; selection: CodexModelSelection }
  | { type: "settings.restoreCodexModelPolicy"; target: "previous" | "builtin" }
  | { type: "settings.writeAppSettingsPatch"; patch: AppSettingsPatch }
  | { type: "settings.readAgentNetworkStatus" }
  | { type: "settings.detectSystemProxy" }
  | { type: "settings.testAgentNetworkConnection"; provider: AgentProvider }
  | { type: "settings.restartAgentSessions" }
  | { type: "settings.readLlmProvider" }
  | { type: "settings.readSubscriptionUsage" }
  | { type: "settings.generateSourceUpgradePrompt"; targetTag: string }
  | { type: "settings.setUpdateAutoDownload"; enabled: boolean }
  | { type: "settings.readManagedUpdateStatus"; discover?: boolean }
  | { type: "settings.requestManagedUpdate"; targetTag: string; prepareOnly?: boolean; interruptWork?: boolean }
  | { type: "skills.search"; query: string; limit?: number }
  | { type: "skills.install"; source: string; skillId: string }
  | { type: "skills.uninstall"; skillId: string }
  | { type: "skills.listInstalled" }
  | {
      type: "settings.writeLlmProvider"
      provider: LlmProviderSnapshot["provider"]
      apiKey: string
      model: string
      baseUrl: string
    }
  | {
      type: "settings.validateLlmProvider"
      provider: LlmProviderSnapshot["provider"]
      apiKey: string
      model: string
      baseUrl: string
    }
  | {
      type: "system.openExternal"
      localPath: string
      /** open_editor/open_preview are retired aliases for the system application. */
      action: "open_finder" | "open_terminal" | "open_editor" | "open_preview" | "open_default"
      line?: number
      column?: number
      editor?: EditorOpenSettings
    }
  | { type: "chat.create"; projectId: string }
  | { type: "chat.startQuickCommand"; projectId: string; name: string; content: string; preferences: import("./types").ChatTurnPreferences }
  | { type: "chat.fork"; chatId: string }
  | { type: "chat.rename"; chatId: string; title: string }
  | { type: "chat.pin"; chatId: string; pinned: boolean }
  | { type: "chat.archive"; chatId: string }
  | { type: "chat.unarchive"; chatId: string }
  | { type: "chat.delete"; chatId: string }
  | { type: "chat.setDraftProtection"; chatIds: string[] }
  | { type: "chat.markRead"; chatId: string }
  | {
      type: "chat.send"
      workspaceRequestId?: string
      requireIdle?: boolean
      chatId?: string
      projectId?: string
      clientTraceId?: string
      provider?: AgentProvider
      content: string
      attachments?: ChatAttachment[]
      model?: string
      modelOptions?: ModelOptions
      effort?: string
      permissionMode?: AgentPermissionMode
    }
  | { type: "codex.predictPrompt"; chatId: string; resultId: string }
  | { type: "chat.cancel"; chatId: string; runId?: string | null }
  | { type: "chat.stopDraining"; chatId: string }
  | {
      type: "chat.exportStandalone"
      chatId: string
      theme: "light" | "dark"
      attachmentMode: StandaloneTranscriptAttachmentMode
    }
  | { type: "chat.loadHistory"; chatId: string; beforeCursor: string; limit: number }
  | { type: "chat.loadToolDetails"; chatId: string; toolIds: string[] }
  | { type: "chat.getAsyncQuestionResponse"; chatId: string; questionKey: string }
  | { type: "chat.answerConversationQuestion"; chatId:string; messageId:string; values:string[] }
  | { type: "chat.respondTool"; chatId: string; toolUseId: string; result: unknown }
  | {
      type: "chat.answerAsyncQuestion"
      chatId: string
      questionKey: string
      submissionId: string
      answers: AsyncQuestionAnswerInput[]
    }
  | {
      type: "message.enqueue"
      workspaceRequestId?: string
      expectedRunId?: string | null
      steer?: boolean
      chatId: string
      content: string
      attachments?: ChatAttachment[]
      provider?: AgentProvider
      model?: string
      modelOptions?: ModelOptions
      permissionMode?: AgentPermissionMode
    }
  | {
      type: "message.steer"
      expectedRunId?: string | null
      chatId: string
      queuedMessageId: string
    }
  | {
      type: "message.updateQueued"
      chatId: string
      queuedMessageId: string
      content?: string
      move?: "up" | "down"
      targetId?: string
    }
  | {
      type: "message.dequeue"
      chatId: string
      queuedMessageId: string
    }
  | { type: "terminal.create"; projectId: string; terminalId: string; cols: number; rows: number; scrollback: number }
  | { type: "terminal.input"; terminalId: string; data: string }
  | { type: "terminal.resize"; terminalId: string; cols: number; rows: number }
  | { type: "terminal.close"; terminalId: string }

export type OpenExternalAction = Extract<ClientCommand, { type: "system.openExternal" }>["action"]

export type ClientEnvelope =
  | { v: 1; type: "subscribe"; id: string; topic: SubscriptionTopic }
  | { v: 1; type: "unsubscribe"; id: string }
  | { v: 1; type: "command"; id: string; command: ClientCommand }

export type ServerSnapshot =
  | { type: "project-schedules"; data: import("./schedules").ProjectSchedulesSnapshot }
  | { type: "sidebar"; data: SidebarData }
  | { type: "local-projects"; data: LocalProjectsSnapshot }
  | { type: "keybindings"; data: KeybindingsSnapshot }
  | { type: "app-settings"; data: AppSettingsSnapshot }
  | { type: "codex-model-policy"; data: CodexModelPolicySnapshot }
  | { type: "claude-model-policy"; data: ClaudeModelPolicySnapshot }
  | { type: "llm-provider"; data: LlmProviderSnapshot }
  | { type: "chat"; data: ChatSnapshot | null }
  | { type: "terminal"; data: TerminalSnapshot | null }

export type ServerEnvelope = { codexModelPolicy?: CodexModelPolicySnapshot; claudeModelPolicy?: ClaudeModelPolicySnapshot } & (
  | { v: 1; type: "snapshot"; id: string; snapshot: ServerSnapshot; stream?: ChatStreamStamp }
  | { v: 1; type: "chat-delta"; id: string; delta: ChatDelta; stream: ChatStreamStamp; baseRevision: number }
  | { v: 1; type: "event"; id: string; event: TerminalEvent | WorkspaceChange }
  | { v: 1; type: "ack"; id: string; result?: unknown | ChatHistoryPage | StandaloneTranscriptExportResult }
  | { v: 1; type: "error"; id?: string; message: string }

)

export function isClientEnvelope(value: unknown): value is ClientEnvelope {
  if (!value || typeof value !== "object") return false
  const candidate = value as Partial<ClientEnvelope>
  return candidate.v === 1 && typeof candidate.type === "string"
}
