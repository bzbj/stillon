import { claudeModelPolicySchema, type ClaudeModelPolicy } from "./claude-model-policy"
import { codexEffortSchema, CODEX_REASONING_OPTIONS, CODEX_MODEL_POLICY, codexModelPolicySchema, type CodexModelPolicy } from "./codex-model-policy"
export { CODEX_REASONING_OPTIONS, CODEX_MODEL_POLICY } from "./codex-model-policy"

export const STORE_VERSION = 2 as const
export const PROTOCOL_VERSION = 1 as const

export type AddonProvider = "deepseek" | "gemini" | "agy"
export type AgentProvider = "claude" | "codex" | AddonProvider
export type UpdatableCliProvider = "claude" | "codex"
export function isAddonProvider(value: unknown): value is AddonProvider { return value === "deepseek" || value === "gemini" || value === "agy" }
export type CodexTransport = "exec" | "app-server"
export type LlmProviderKind = "openai" | "openrouter" | "custom"
export type AppThemePreference = "light" | "dark" | "system"
export type ChatSendShortcut = "enter" | "ctrl-enter"

export type ChatSoundPreference = "never" | "unfocused" | "always"
export type ChatSoundId = "blow" | "bottle" | "frog" | "funk" | "glass" | "ping" | "pop" | "purr" | "tink"
export type DefaultProviderPreference = "last_used" | AgentProvider
/** Compatibility field for older clients; file opening always uses the system application. */
export type EditorPreset = "system"
export const DEFAULT_OPENAI_SDK_MODEL = "gpt-5.4-mini"
export const DEFAULT_OPENROUTER_SDK_MODEL = "moonshotai/kimi-k2.5:nitro"

export type AttachmentKind = "image" | "file"
export type StandaloneTranscriptAttachmentMode = "metadata" | "bundle"
export type StandaloneTranscriptTheme = "light" | "dark"

export interface SkillSearchResult {
  id: string
  skillId: string
  name: string
  installs: number
  source: string
}

export interface SkillSearchSnapshot {
  query: string
  searchType: string
  skills: SkillSearchResult[]
  count: number
  duration_ms: number
}

export interface SkillInstallResult {
  source: string
  skillId: string
  command: string[]
  cwd: string
  stdout: string
  stderr: string
}

export interface SkillUninstallResult {
  skillId: string
  command: string[]
  cwd: string
  stdout: string
  stderr: string
}

export type SubscriptionUsageProvider = "codex" | "claude"
export type SubscriptionUsageWindowId = "five_hour" | "weekly" | "fable_weekly"
export type SubscriptionUsageStatus = "available" | "unavailable" | "error" | "stale"
export type SubscriptionUsageReadinessStatus = "ready" | "needs_setup" | "unavailable" | "error" | "unknown"

export interface SubscriptionUsageWindow {
  id: SubscriptionUsageWindowId
  label: string
  usedPercent: number | null
  windowMinutes?: number
  resetsAt?: number | null
  resetsAtText?: string | null
}

export interface SubscriptionUsageProviderSnapshot {
  provider: SubscriptionUsageProvider
  label: string
  readinessStatus: SubscriptionUsageReadinessStatus
  readinessError: string | null
  status: SubscriptionUsageStatus
  planType?: string | null
  accountEmail?: string | null
  source: string
  updatedAt: number | null
  error: string | null
  windows: SubscriptionUsageWindow[]
}

export interface SubscriptionUsageSnapshot {
  generatedAt: number
  providers: SubscriptionUsageProviderSnapshot[]
}

export interface InstalledSkillSummary {
  name: string
  source: string
  sourceType: string
  sourceUrl: string
  skillPath?: string
  installedAt: string
  updatedAt: string
  pluginName?: string
}

export interface InstalledSkillsSnapshot {
  lockFilePath: string
  skills: InstalledSkillSummary[]
}

export interface ChatAttachment {
  uploadDigest?: string
  id: string
  kind: AttachmentKind
  displayName: string
  absolutePath: string
  relativePath: string
  contentUrl: string
  mimeType: string
  size: number
}

export interface StandaloneTranscriptBundle {
  version: 1
  chatId: string
  title: string
  localPath: string
  exportedAt: string
  viewerVersion: string
  theme: StandaloneTranscriptTheme
  attachmentMode: StandaloneTranscriptAttachmentMode
  messages: TranscriptEntry[]
  /** Answer state for exported async questions; read-only in the viewer. */
  asyncQuestionResponses?: AsyncQuestionResponse[]
}

export interface StandaloneTranscriptExportResult {
  ok: true
  outputDir: string
  indexHtmlPath: string
  transcriptJsonPath: string
  attachmentMode: StandaloneTranscriptAttachmentMode
  totalAttachmentCount: number
  bundledAttachmentCount: number
  shareSlug: string
  shareUrl: string
  uploadedFileCount: number
}

export interface StandaloneTranscriptExportFailureResult {
  ok: false
  error: string
  outputDir: string
  transcriptJsonPath: string
  transcriptFileName: string
  transcriptJson: string
  shareSlug: string
  shareUrl: string
}

export type StandaloneTranscriptExportCommandResult =
  | StandaloneTranscriptExportResult
  | StandaloneTranscriptExportFailureResult

export interface QueuedChatMessage {
  /** Server-authored grant; never read from a browser command. */
  scheduleAccess?: boolean
  /** Restricts the attachments to the selection visible at send time. */
  workspaceRequestId?: string
  id: string
  content: string
  attachments: ChatAttachment[]
  createdAt: number
  provider?: AgentProvider
  model?: string
  modelOptions?: ModelOptions
  permissionMode?: AgentPermissionMode
  /** Set when this queued message carries an async-question answer. */
  asyncQuestionSubmissionId?: string
  asyncQuestionKey?: string
  /** Snapshot only: ↑ picked this message and it runs as soon as the current run has stopped. */
  sendingNow?: boolean
  deliveryUnconfirmed?: boolean
}

export interface InternalUserAttachmentsData {
  userText: string
  attachments: ChatAttachment[]
  llmHintText: string
}

export interface ProviderModelOption {
  id: string
  label: string
  description?: string
  supportsEffort: boolean
  aliases?: readonly string[]
  contextWindowOptions?: readonly ProviderContextWindowOption[]
  supportsMaxReasoningEffort?: boolean
  supportedReasoningEfforts?: readonly CodexReasoningEffort[]
  supportsFastMode?: boolean
  efforts?: ProviderEffortOption[]
  defaultEffort?: string
}

export interface ProviderEffortOption {
  id: string
  label: string
}

export interface ProviderPermissionOption<TPermissionMode extends string = string> {
  id: TPermissionMode
  label: string
  description: string
}

export interface ProviderContextWindowOption {
  id: ClaudeContextWindow
  label: string
}

export const CLAUDE_REASONING_OPTIONS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "XHigh" },
  { id: "max", label: "Max" },
] as const satisfies readonly ProviderEffortOption[]

export type ClaudeReasoningEffort = (typeof CLAUDE_REASONING_OPTIONS)[number]["id"]
export type CodexReasoningEffort = string
export const DEEPSEEK_REASONING_OPTIONS = [
  { id: "off", label: "Off" }, { id: "low", label: "Low" },
  { id: "high", label: "High" }, { id: "max", label: "Max" },
] as const
export type DeepSeekReasoningEffort = (typeof DEEPSEEK_REASONING_OPTIONS)[number]["id"]
export interface AddonModelOptions { reasoningEffort: string }
export type DeepSeekModelOptions = AddonModelOptions
export const DEEPSEEK_PERMISSION_OPTIONS = [
  { id: "request", label: "Workspace Access", description: "Work in the workspace and ask before other operations." },
  { id: "full", label: "Full Access", description: "Run without sandbox restrictions or approval prompts." },
] as const
export type DeepSeekPermissionMode = "request" | "full"
export function normalizeAddonPreference(provider: AddonProvider, value?: {
  model?: string; modelOptions?: Partial<AddonModelOptions>; permissionMode?: unknown; effort?: unknown
}): ProviderPreference<AddonModelOptions, DeepSeekPermissionMode> & { permissionMode: DeepSeekPermissionMode } {
  if (provider === "agy") return normalizeAgyPreference(value)
  if (provider === "gemini") return normalizeGeminiPreference(value)
  return normalizeDeepSeekPreference(value)
}
type AgyInput = { model?: string; modelOptions?: Partial<AddonModelOptions>; effort?: unknown }
function normalizeAgyPreference(value?: AgyInput) {
  const effort = value?.modelOptions?.reasoningEffort ?? value?.effort
  return { ...normalizeGeminiPreference(value), modelOptions: {
    reasoningEffort: typeof effort === "string" && effort.length && effort.length <= 256 ? effort : "default",
  } }
}
export function agyDefaults(value?: AgyInput, patch?: AgyInput) {
  if (!value && !patch) return {}
  const changed = patch?.model && patch.model !== value?.model
  return { agy: normalizeAgyPreference({ ...value, ...patch,
    modelOptions: patch?.modelOptions ?? (changed ? undefined : value?.modelOptions) }) }
}
// Keep older settings unchanged until a Gemini default is explicitly saved.
export function geminiDefaults(value?: { model?: string }) {
  return value ? { gemini: normalizeGeminiPreference(value) } : {}
}
function normalizeGeminiPreference(value?: { model?: string }) {
  return { model: typeof value?.model === "string" && value.model.trim() ? value.model : "default",
    modelOptions: { reasoningEffort: "default" }, permissionMode: "request" as const }
}
export function normalizeDeepSeekPreference(value?: {
  model?: string; modelOptions?: Partial<DeepSeekModelOptions>; permissionMode?: unknown; effort?: unknown
}): ProviderPreference<DeepSeekModelOptions, DeepSeekPermissionMode> & { permissionMode: DeepSeekPermissionMode } {
  const effort = value?.modelOptions?.reasoningEffort ?? value?.effort
  return {
    model: typeof value?.model === "string" && value.model.trim() ? value.model : "deepseek-flash",
    modelOptions: { reasoningEffort: typeof effort === "string" && effort.length > 0 && effort.length <= 256 ? effort : (value?.model?.startsWith("dsh:") ? "default" : "high") },
    permissionMode: value?.permissionMode === "full" ? "full" : "request",
  }
}
export type ClaudeContextWindow = "200k" | "1m"
export type ServiceTier = "fast"

export const CLAUDE_PERMISSION_OPTIONS = [
  { id: "default", label: "Default Approval", description: "Use Claude Code's standard permission prompts." },
  { id: "acceptEdits", label: "Accept Edits", description: "Auto-accept file edits while keeping other prompts." },
  { id: "auto", label: "Auto Approve", description: "Let Claude Code classify permission prompts automatically." },
  { id: "dontAsk", label: "Deny Unapproved", description: "Do not ask; deny actions that are not already allowed." },
  { id: "bypassPermissions", label: "Bypass Permissions", description: "Bypass permission checks for trusted local work." },
] as const satisfies readonly ProviderPermissionOption[]

export const CODEX_PERMISSION_OPTIONS = [
  { id: "request", label: "Request Approval", description: "Work in the sandbox and ask before crossing it." },
  { id: "auto", label: "Auto Approve", description: "Work in the sandbox and route approvals to auto-review." },
  { id: "full", label: "Full Access", description: "Run without sandbox restrictions or approval prompts." },
] as const satisfies readonly ProviderPermissionOption[]

export type ClaudePermissionMode = (typeof CLAUDE_PERMISSION_OPTIONS)[number]["id"]
export type CodexPermissionMode = (typeof CODEX_PERMISSION_OPTIONS)[number]["id"]
export type AgentPermissionMode = ClaudePermissionMode | CodexPermissionMode

export interface ClaudeModelOptions {
  fastMode?: boolean
  reasoningEffort: ClaudeReasoningEffort
  contextWindow: ClaudeContextWindow
}

export interface CodexModelOptions {
  reasoningEffort: CodexReasoningEffort
  fastMode: boolean
}

export interface ProviderModelOptionsByProvider {
  claude: ClaudeModelOptions
  codex: CodexModelOptions
  gemini: AddonModelOptions
  agy: AddonModelOptions
  deepseek: DeepSeekModelOptions
}

export interface ProviderPreference<TModelOptions, TPermissionMode extends string = string> {
  model: string
  modelOptions: TModelOptions
  permissionMode?: TPermissionMode
}

export type ChatProviderPreferences = {
  claude: ProviderPreference<ClaudeModelOptions, ClaudePermissionMode>
  codex: ProviderPreference<CodexModelOptions, CodexPermissionMode>
  /** Optional on older persisted snapshots. */
  gemini?: ProviderPreference<AddonModelOptions, "request">
  agy?: ProviderPreference<AddonModelOptions, "request">
  deepseek?: ProviderPreference<DeepSeekModelOptions, DeepSeekPermissionMode>
}

export type ChatTurnPreferences =
  | { [P in AddonProvider]: { provider: P; model: string; modelOptions: AddonModelOptions; permissionMode: DeepSeekPermissionMode } }[AddonProvider]
  | {
      provider: "claude"
      model: string
      modelOptions: ClaudeModelOptions
      permissionMode: ClaudePermissionMode
    }
  | {
      provider: "codex"
      model: string
      modelOptions: CodexModelOptions
      permissionMode: CodexPermissionMode
    }

export type ModelOptions = Partial<{
  [K in AgentProvider]: Partial<ProviderModelOptionsByProvider[K]>
}>

export const DEFAULT_CLAUDE_MODEL_OPTIONS = {
  reasoningEffort: "high",
  contextWindow: "200k",
} as const satisfies ClaudeModelOptions

export const DEFAULT_CODEX_MODEL_OPTIONS = {
  reasoningEffort: "xhigh",
  fastMode: true,
} as const satisfies CodexModelOptions

export const DEFAULT_CLAUDE_PERMISSION_MODE: ClaudePermissionMode = "acceptEdits"
export const DEFAULT_CODEX_PERMISSION_MODE: CodexPermissionMode = "full"

const CODEX_STANDARD_REASONING_EFFORTS = ["low", "medium", "high", "xhigh"] as const
export const CODEX_MODELS = CODEX_MODEL_POLICY.models
export type CodexModelRole = keyof typeof CODEX_MODEL_POLICY.roles

export function getCodexModelForRole(role: CodexModelRole): string {
  return CODEX_MODEL_POLICY.roles[role]
}

export function isClaudeReasoningEffort(value: unknown): value is ClaudeReasoningEffort {
  return CLAUDE_REASONING_OPTIONS.some((option) => option.id === value)
}

export function isCodexReasoningEffort(value: unknown): value is CodexReasoningEffort {
  return codexEffortSchema.safeParse(value).success
}

export function isClaudePermissionMode(value: unknown): value is ClaudePermissionMode {
  return CLAUDE_PERMISSION_OPTIONS.some((option) => option.id === value)
}

export function isCodexPermissionMode(value: unknown): value is CodexPermissionMode {
  return CODEX_PERMISSION_OPTIONS.some((option) => option.id === value)
}

export function normalizeClaudePermissionMode(value: unknown): ClaudePermissionMode {
  return isClaudePermissionMode(value) ? value : DEFAULT_CLAUDE_PERMISSION_MODE
}

export function normalizeCodexPermissionMode(value: unknown): CodexPermissionMode {
  return isCodexPermissionMode(value) ? value : DEFAULT_CODEX_PERMISSION_MODE
}

export const CLAUDE_CONTEXT_WINDOW_OPTIONS = [
  { id: "200k", label: "200k" },
  { id: "1m", label: "1M" },
] as const satisfies readonly ProviderContextWindowOption[]

export function isClaudeContextWindow(value: unknown): value is ClaudeContextWindow {
  return CLAUDE_CONTEXT_WINDOW_OPTIONS.some((option) => option.id === value)
}

function titleCaseWord(value: string) {
  return value.length === 0 ? value : `${value[0]?.toUpperCase() ?? ""}${value.slice(1)}`
}

export function deriveClaudeModelLabel(modelId: string): string {
  const parts = modelId.replace(/^claude-/, "").split("-").filter(Boolean)
  if (parts.length === 0) return modelId
  return titleCaseWord(parts[0] ?? modelId)
}

export interface ProviderCatalogEntry {
  id: AgentProvider
  label: string
  defaultModel: string
  defaultEffort?: string
  models: ProviderModelOption[]
  efforts: ProviderEffortOption[]
  capabilities?: { resume: boolean; fork: boolean; images: boolean; streaming: boolean; questions: boolean; permissions: ("request" | "full")[]; modelManagement?: boolean }
}

export const PROVIDERS: ProviderCatalogEntry[] = [
  // Keep the existing provider ordering for policy initialization below.
  {
    id: "claude",
    label: "Claude",
    defaultModel: "claude-sonnet-4-6",
    defaultEffort: "high",
    models: [
      {
        id: "claude-fable-5",
        label: deriveClaudeModelLabel("claude-fable-5"),
        supportsEffort: true,
        aliases: ["fable"],
        contextWindowOptions: [{ id: "1m", label: "1M" }],
        supportsMaxReasoningEffort: true,
      },
      {
        id: "claude-opus-4-8",
        label: deriveClaudeModelLabel("claude-opus-4-8"),
        supportsEffort: true,
        aliases: ["opus"],
        contextWindowOptions: [...CLAUDE_CONTEXT_WINDOW_OPTIONS],
        supportsMaxReasoningEffort: true,
      },
      {
        id: "claude-sonnet-4-6",
        label: deriveClaudeModelLabel("claude-sonnet-4-6"),
        supportsEffort: true,
        aliases: ["sonnet"],
        contextWindowOptions: [...CLAUDE_CONTEXT_WINDOW_OPTIONS],
      },
      {
        id: "claude-haiku-4-5-20251001",
        label: deriveClaudeModelLabel("claude-haiku-4-5-20251001"),
        supportsEffort: true,
        aliases: ["haiku"],
      },
    ],
    efforts: [...CLAUDE_REASONING_OPTIONS],
  },
  {
    id: "codex",
    label: "Codex",
    defaultModel: getCodexModelForRole("conversation"),
    models: CODEX_MODELS,
    efforts: [...CODEX_REASONING_OPTIONS],
  },
  {
    id: "gemini", label: "Gemini CLI", defaultModel: "default",
    models: [{ id: "default", label: "CLI default", supportsEffort: false }], efforts: [],
  },
  {
    id: "agy", label: "Antigravity CLI", defaultModel: "default",
    models: [{ id: "default", label: "CLI default", supportsEffort: false }], efforts: [],
  },
  {
    id: "deepseek",
    label: "DeepSeek Harness",
    defaultModel: "deepseek-flash",
    defaultEffort: "high",
    models: [
      { id: "deepseek-flash", label: "DeepSeek Flash", supportsEffort: true },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", supportsEffort: true },
    ],
    efforts: [...DEEPSEEK_REASONING_OPTIONS],
  },
]

export const BUNDLED_CLAUDE_MODEL_POLICY: ClaudeModelPolicy = claudeModelPolicySchema.parse({
  models: PROVIDERS[0]!.models,
  defaultModel: "claude-opus-4-8",
})

export function applyClaudeModelPolicy(value: ClaudeModelPolicy) {
  const validated = claudeModelPolicySchema.parse(value)
  const claude = PROVIDERS.find((provider) => provider.id === "claude")!
  claude.models = validated.models
  claude.defaultModel = validated.defaultModel
}

export function applyCodexModelPolicy(value: CodexModelPolicy) {
  const validated = codexModelPolicySchema.parse(value)
  CODEX_MODELS.splice(0, CODEX_MODELS.length, ...validated.models)
  Object.assign(CODEX_MODEL_POLICY.roles, validated.roles)
  const codex = PROVIDERS.find((provider) => provider.id === "codex")!
  codex.defaultModel = validated.roles.conversation
  codex.models = CODEX_MODELS
}

export function getProviderCatalog(provider: AgentProvider): ProviderCatalogEntry {
  const entry = PROVIDERS.find((candidate) => candidate.id === provider)
  if (!entry) {
    throw new Error(`Unknown provider: ${provider}`)
  }
  return entry
}

function getProviderModelMatch(provider: AgentProvider, modelId?: string): ProviderModelOption | undefined {
  if (!modelId) return undefined

  return getProviderCatalog(provider).models.find((candidate) =>
    candidate.id === modelId || candidate.aliases?.includes(modelId)
  )
}

export function normalizeProviderModelId(
  provider: AgentProvider,
  modelId?: string,
  fallbackModelId?: string
): string {
  return getProviderModelMatch(provider, modelId)?.id
    ?? fallbackModelId
    ?? getProviderCatalog(provider).defaultModel
}

export function normalizeClaudeModelId(modelId?: string, fallbackModelId = getProviderCatalog("claude").defaultModel): string {
  return normalizeProviderModelId("claude", modelId, fallbackModelId)
}

export function normalizeCodexModelId(modelId?: string, fallbackModelId = getCodexModelForRole("conversation")): string {
  return normalizeProviderModelId("codex", modelId, fallbackModelId)
}

export function getProviderModelOption(provider: AgentProvider, modelId: string): ProviderModelOption | undefined {
  const normalizedModelId = normalizeProviderModelId(provider, modelId)
  return getProviderCatalog(provider).models.find((candidate) => candidate.id === normalizedModelId)
}

export function getClaudeModelOption(modelId: string): ProviderModelOption | undefined {
  return getProviderModelOption("claude", modelId)
}

export function getCodexModelOption(modelId: string): ProviderModelOption | undefined {
  return getProviderModelOption("codex", modelId)
}

export function getCodexReasoningOptions(modelId: string): readonly CodexReasoningEffort[] {
  return getCodexModelOption(modelId)?.supportedReasoningEfforts ?? CODEX_STANDARD_REASONING_EFFORTS
}

export function normalizeCodexReasoningEffort(modelId: string, effort?: unknown): CodexReasoningEffort {
  const supportedEfforts = getCodexReasoningOptions(modelId)
  if (isCodexReasoningEffort(effort) && supportedEfforts.includes(effort)) {
    return effort
  }
  if (supportedEfforts.includes(DEFAULT_CODEX_MODEL_OPTIONS.reasoningEffort)) {
    return DEFAULT_CODEX_MODEL_OPTIONS.reasoningEffort
  }
  return supportedEfforts[0] ?? DEFAULT_CODEX_MODEL_OPTIONS.reasoningEffort
}

export function supportsCodexFastMode(modelId: string): boolean {
  return Boolean(getCodexModelOption(modelId)?.supportsFastMode)
}

export function normalizeCodexOptions(
  modelId: string,
  modelOptions?: Partial<Record<keyof CodexModelOptions, unknown>>,
  legacyEffort?: unknown,
): CodexModelOptions {
  const model = normalizeCodexModelId(modelId)
  const fastMode = modelOptions?.fastMode
  return {
    reasoningEffort: normalizeCodexReasoningEffort(model, modelOptions?.reasoningEffort ?? legacyEffort),
    fastMode: supportsCodexFastMode(model) && (typeof fastMode === "boolean" ? fastMode : DEFAULT_CODEX_MODEL_OPTIONS.fastMode),
  }
}

export function normalizeCodexPreference(value?: {
  model?: unknown
  effort?: unknown
  modelOptions?: Partial<Record<keyof CodexModelOptions, unknown>>
  permissionMode?: unknown
}): ProviderPreference<CodexModelOptions, CodexPermissionMode> {
  const model = normalizeCodexModelId(typeof value?.model === "string" ? value.model : undefined)
  return {
    model,
    modelOptions: normalizeCodexOptions(model, value?.modelOptions, value?.effort),
    permissionMode: normalizeCodexPermissionMode(value?.permissionMode),
  }
}

export function supportsClaudeMaxReasoningEffort(modelId: string): boolean {
  return Boolean(getClaudeModelOption(modelId)?.supportsMaxReasoningEffort)
}

export function getClaudeContextWindowOptions(modelId: string): readonly ProviderContextWindowOption[] {
  return getClaudeModelOption(modelId)?.contextWindowOptions ?? []
}

export function normalizeClaudeContextWindow(modelId: string, contextWindow?: unknown): ClaudeContextWindow {
  const options = getClaudeContextWindowOptions(modelId)
  if (options.length === 0) return DEFAULT_CLAUDE_MODEL_OPTIONS.contextWindow
  return options.some((option) => option.id === contextWindow)
    ? contextWindow as ClaudeContextWindow
    : options[0]?.id ?? DEFAULT_CLAUDE_MODEL_OPTIONS.contextWindow
}

export function resolveClaudeApiModelId(modelId: string, contextWindow?: ClaudeContextWindow): string {
  return contextWindow === "1m" ? `${modelId}[1m]` : modelId
}

export function resolveClaudeContextWindowTokens(contextWindow: ClaudeContextWindow): number {
  switch (contextWindow) {
    case "1m":
      return 1_000_000
    case "200k":
    default:
      return 200_000
  }
}

export type StillOnStatus =
  | "idle"
  | "starting"
  | "running"
  | "waiting_for_user"
  | "failed"
  // The run was stopped and its processes are being confirmed gone.
  | "stopping"
  // The run's processes could not be confirmed gone; nothing resumes until a retry succeeds.
  | "stop_failed"

export interface ProjectSummary {
  id: string
  localPath: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface SidebarChatRow {
  pinned?: boolean
  _id: string
  _creationTime: number
  chatId: string
  title: string
  status: StillOnStatus
  unread: boolean
  localPath: string
  provider: AgentProvider | null
  lastMessageAt?: number
  hasAutomation: boolean
  canFork?: boolean
}

export interface SidebarView {
  version: 1
  previewVersion?: 1
  groups: Array<{ groupKey: string; limit: number }>
  archived?: { groupKey: string; limit: number }
  search?: string
  searchLimit?: number
  activeChatId?: string
}

export interface SidebarActivity {
  working: boolean
  unreadResult: boolean
  attention: boolean
  unreadCount: number
  waitingChatIds: string[]
}

export interface SidebarProjectGroup {
  groupKey: string
  title: string
  realTitle: string
  sidebarTitle?: string
  description?: string
  localPath: string
  chats: SidebarChatRow[]
  previewChats: SidebarChatRow[]
  olderChats: SidebarChatRow[]
  archivedChats?: SidebarChatRow[]
  defaultCollapsed: boolean
  lastActivityAt?: number
  activity?: SidebarActivity
  activeChatId?: string
  chatPage?: { previewLimit?: number; limit: number; total: number; hasMore: boolean; archivedLimit: number; archivedTotal: number }
}

export interface SidebarData {
  lazyVersion?: 1
  previewVersion?: 1
  search?: string
  searchLimit?: number
  searchHasMore?: boolean
  activeChat?: { chatId: string; projectId: string | null }
  projectGroups: SidebarProjectGroup[]
}

export interface LocalProjectSummary {
  localPath: string
  title: string
  source: "saved" | "discovered"
  lastOpenedAt?: number
  chatCount: number
}

export interface LocalProjectsSnapshot {
  machine: {
    id: "local"
    displayName: string
    platform: NodeJS.Platform
  }
  projects: LocalProjectSummary[]
  isDiscovering?: boolean
}

export type CodexApiTransport = "auto" | "https"

export type AgentNetworkMode = "system" | "detected" | "manual"

export interface AgentNetworkProxySettings {
  mode: AgentNetworkMode
  httpProxy: string
  httpsProxy: string
  allProxy: string
  noProxy: string
}

export type AgentNetworkProxySource = "settings" | "inherited" | "system"

export interface AgentNetworkEffectiveProxy {
  variable: "HTTP_PROXY" | "HTTPS_PROXY" | "ALL_PROXY" | "NO_PROXY"
  value: string
  source: AgentNetworkProxySource
}

export interface AgentNetworkStatus {
  mode: AgentNetworkMode
  source: AgentNetworkProxySource
  sourceLabel: string
  effectiveProxy: AgentNetworkEffectiveProxy[]
  restartRequired: boolean
}

export interface AgentNetworkDetectionResult {
  status: "detected" | "none" | "unsupported" | "pac_only" | "error"
  platform: NodeJS.Platform
  sourceLabel: string
  settings: AgentNetworkProxySettings | null
  message: string
  pacUrlDetected: boolean
}

export interface AgentNetworkConnectionTestResult {
  ok: boolean
  provider: AgentProvider
  targetLabel: string
  sourceLabel: string
  proxy: string | null
  durationMs: number
  errorCode:
    | "dns_failed"
    | "proxy_unreachable"
    | "proxy_auth_required"
    | "proxy_rejected"
    | "tls_failed"
    | "http_failed"
    | "timeout"
    | "invalid_configuration"
    | null
  message: string
}

export interface AppSettingsSnapshot {
  showSessionStatistics?: boolean
  workspaceCollapseVersions?: import("./workspace-collapse").WorkspaceCollapseVersions
  workspaceCollapsed?: import("./workspace-collapse").WorkspaceCollapsed
  quickCommands?: import("./quick-commands").QuickCommandsSettings
  appearance: import("./appearance").AppearanceSettings
  browserSettingsMigrated: boolean
  machineName: string
  theme: AppThemePreference
  codexPromptPredictions?: boolean
  codexFollowUp?: "steer" | "queue"
  chatSendShortcut?: ChatSendShortcut
  chatSoundPreference: ChatSoundPreference
  chatSoundId: ChatSoundId
  terminal: {
    scrollbackLines: number
    minColumnWidth: number
  }
  editor: {
    preset: EditorPreset
    commandTemplate: string
  }
  defaultProvider: DefaultProviderPreference
  codexTransport: CodexTransport
  /** Missing on older clients; Automatic preserves the Codex user configuration. */
  codexApiTransport?: CodexApiTransport
  providerDefaults: ChatProviderPreferences
  network: AgentNetworkProxySettings
  /**
   * Server-persisted default project, so the choice follows the user across
   * browsers, devices, and origins instead of living only in browser storage.
   */
  defaultProjectId: string | null
  warning: string | null
  filePathDisplay: string
}

export interface AppSettingsPatch {
  showSessionStatistics?: boolean
  workspaceCollapseExpectedVersions?: import("./workspace-collapse").WorkspaceCollapseVersions
  workspaceCollapsed?: import("./workspace-collapse").WorkspaceCollapsed
  quickCommands?: import("./quick-commands").QuickCommandsPatch
  appearance?: Partial<import("./appearance").AppearanceSettings>
  browserSettingsMigrated?: boolean
  machineName?: string
  theme?: AppThemePreference
  codexPromptPredictions?: boolean
  codexFollowUp?: "steer" | "queue"
  chatSendShortcut?: ChatSendShortcut
  chatSoundPreference?: ChatSoundPreference
  chatSoundId?: ChatSoundId
  terminal?: Partial<AppSettingsSnapshot["terminal"]>
  editor?: Partial<AppSettingsSnapshot["editor"]>
  defaultProvider?: DefaultProviderPreference
  codexTransport?: CodexTransport
  codexApiTransport?: CodexApiTransport
  defaultProjectId?: string | null
  providerDefaults?: {
    claude?: Partial<ProviderPreference<ClaudeModelOptions>>
    codex?: Partial<ProviderPreference<CodexModelOptions>>
    gemini?: Partial<ProviderPreference<AddonModelOptions>>
    agy?: Partial<ProviderPreference<AddonModelOptions>>
    deepseek?: Partial<ProviderPreference<DeepSeekModelOptions>>
  }
  network?: Partial<AgentNetworkProxySettings>
}

export interface LlmProviderFile {
  provider?: LlmProviderKind
  apiKey?: string
  model?: string
  baseUrl?: string | null
}

export interface LlmProviderSnapshot {
  provider: LlmProviderKind
  apiKey: string
  model: string
  baseUrl: string
  resolvedBaseUrl: string
  enabled: boolean
  warning: string | null
  filePathDisplay: string
}

export interface LlmProviderValidationResult {
  ok: boolean
  error: unknown | null
}

export type KeybindingAction =
  | "toggleEmbeddedTerminal"
  | "openInFinder"
  | "openInEditor"
  | "addSplitTerminal"
  | "jumpToSidebarChat"
  | "createChatInCurrentProject"
  | "openAddProject"

export const DEFAULT_KEYBINDINGS: Record<KeybindingAction, string[]> = {
  toggleEmbeddedTerminal: ["cmd+j", "ctrl+`"],
  openInFinder: ["cmd+alt+f", "ctrl+alt+f"],
  openInEditor: ["cmd+shift+o", "ctrl+shift+o"],
  addSplitTerminal: ["cmd+/", "ctrl+/"],
  jumpToSidebarChat: ["cmd+alt"],
  createChatInCurrentProject: ["cmd+alt+n"],
  openAddProject: ["cmd+alt+o"],
}

export interface KeybindingsSnapshot {
  bindings: Record<KeybindingAction, string[]>
  warning: string | null
  filePathDisplay: string
}

export interface McpServerInfo {
  name: string
  status: string
  error?: string
}

export interface AccountInfo {
  email?: string
  organization?: string
  subscriptionType?: string
  tokenSource?: string
  apiKeySource?: string
}

export interface AskUserQuestionOption {
  label: string
  description?: string
}

export interface AskUserQuestionItem {
  id?: string
  question: string
  header?: string
  options?: AskUserQuestionOption[]
  multiSelect?: boolean
}

export type AskUserQuestionAnswerMap = Record<string, string[]>

/**
 * One question from a Codex asynchronous `request_user_input_async` agent
 * message. `index` is the position in the provider's original array and is the
 * only safe identity for a question: titles may repeat.
 */
export interface AsyncQuestionItem {
  index: number
  title: string
  options: string[] | null
}

/**
 * Metadata preserved from an async agent message. The plain text stays on the
 * entry so older builds can still render the question as text.
 */
export interface AsyncQuestionContext {
  threadId: string
  originTurnId: string
  providerItemId: string
  questions: AsyncQuestionItem[]
}

export type AsyncQuestionDeliveryStatus =
  | "submitting"
  | "queued"
  | "accepted"
  | "failed"
  | "delivery_unknown"

export interface AsyncQuestionAnswerInput {
  index: number
  value: string
}

/** Durable record of one answer submission, stored in the answer journal. */
export interface AsyncQuestionResponse {
  schemaVersion: 1
  chatId: string
  questionKey: string
  submissionId: string
  answers: AsyncQuestionAnswerInput[]
  status: AsyncQuestionDeliveryStatus
  error?: string | null
  localMessageId?: string | null
  providerTurnId?: string | null
  createdAt: number
  updatedAt: number
}

export const ASYNC_QUESTION_RESPONSE_SCHEMA_VERSION = 1

export const ASYNC_QUESTION_MAX_QUESTIONS = 20
export const ASYNC_QUESTION_MAX_ANSWER_BYTES = 8_000
export const ASYNC_QUESTION_MAX_TITLE_BYTES = 2_000
export const ASYNC_QUESTION_MAX_OPTION_BYTES = 1_000

/**
 * Stable identity of an async question. Structured JSON tuple, not a delimiter
 * join, so ids containing the delimiter cannot collide.
 */
export function asyncQuestionKey(
  context: Pick<AsyncQuestionContext, "threadId" | "originTurnId" | "providerItemId">
): string {
  return JSON.stringify([context.threadId, context.originTurnId, context.providerItemId])
}

export interface TodoItem {
  content: string
  status: "pending" | "in_progress" | "completed"
  activeForm: string
}

interface TranscriptEntryBase {
  _id: string
  messageId?: string
  createdAt: number
  hidden?: boolean
  debugRaw?: string
}

interface ToolCallBase<TKind extends string, TInput> {
  kind: "tool"
  toolKind: TKind
  toolName: string
  toolId: string
  input: TInput
  rawInput?: Record<string, unknown>
}

export interface AskUserQuestionToolCall
  extends ToolCallBase<"ask_user_question", { questions: AskUserQuestionItem[] }> { }

export interface ExitPlanModeToolCall
  extends ToolCallBase<"exit_plan_mode", { plan?: string; summary?: string }> { }

export interface TodoWriteToolCall
  extends ToolCallBase<"todo_write", { todos: TodoItem[] }> { }

export interface SkillToolCall
  extends ToolCallBase<"skill", { skill: string }> { }

export interface GlobToolCall
  extends ToolCallBase<"glob", { pattern: string }> { }

export interface GrepToolCall
  extends ToolCallBase<"grep", { pattern: string; outputMode?: string }> { }

export interface BashToolCall
  extends ToolCallBase<"bash", { command: string; description?: string; timeoutMs?: number; runInBackground?: boolean }> { }

export interface WebSearchToolCall
  extends ToolCallBase<"web_search", { query: string }> { }

export interface ReadFileToolCall
  extends ToolCallBase<"read_file", { filePath: string }> { }

export interface WriteFileToolCall
  extends ToolCallBase<"write_file", { filePath: string; content: string }> { }

export interface EditFileToolCall
  extends ToolCallBase<"edit_file", { filePath: string; oldString: string; newString: string }> { }

export interface DeleteFileToolCall
  extends ToolCallBase<"delete_file", { filePath: string; content: string }> { }

export interface SubagentTaskToolCall
  extends ToolCallBase<"subagent_task", { subagentType?: string }> { }

export interface McpGenericToolCall
  extends ToolCallBase<"mcp_generic", { server: string; tool: string; payload: Record<string, unknown> }> { }

export interface UnknownToolCall
  extends ToolCallBase<"unknown_tool", { payload: Record<string, unknown> }> { }

export type NormalizedToolCall =
  | AskUserQuestionToolCall
  | ExitPlanModeToolCall
  | TodoWriteToolCall
  | SkillToolCall
  | GlobToolCall
  | GrepToolCall
  | BashToolCall
  | WebSearchToolCall
  | ReadFileToolCall
  | WriteFileToolCall
  | EditFileToolCall
  | DeleteFileToolCall
  | SubagentTaskToolCall
  | McpGenericToolCall
  | UnknownToolCall

export interface ToolResultEntry extends TranscriptEntryBase {
  kind: "tool_result"
  toolId: string
  content: unknown
  isError?: boolean
}

export interface UserPromptEntry extends TranscriptEntryBase {
  sharedAgentTask?: true
  scheduleSource?: import("./schedules").ScheduleSource
  kind: "user_prompt"
  content: string
  attachments?: ChatAttachment[]
  steered?: boolean
}

export interface SystemInitEntry extends TranscriptEntryBase {
  kind: "system_init"
  provider: AgentProvider
  model: string
  tools: string[]
  agents: string[]
  slashCommands: string[]
  mcpServers: McpServerInfo[]
}

export interface AccountInfoEntry extends TranscriptEntryBase {
  kind: "account_info"
  accountInfo: AccountInfo
}

export interface AssistantTextEntry extends TranscriptEntryBase {
  kind: "assistant_text"
  finalAnswer?: boolean
  text: string
  /**
   * Present only when the provider sent a structured async question. Old
   * entries and ordinary text messages never carry it.
   */
  asyncQuestion?: AsyncQuestionContext
}

export interface ToolCallEntry extends TranscriptEntryBase {
  kind: "tool_call"
  tool: NormalizedToolCall
}

export interface ResultEntry extends TranscriptEntryBase {
  kind: "result"
  subtype: "success" | "error" | "cancelled"
  isError: boolean
  durationMs: number
  result: string
  costUsd?: number
}

export interface StatusEntry extends TranscriptEntryBase {
  activityKey?: string
  kind: "status"
  status: string
}

export interface ContextWindowUsageSnapshot {
  usedTokens: number
  totalProcessedTokens?: number
  maxTokens?: number
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
  reasoningOutputTokens?: number
  lastUsedTokens?: number
  lastInputTokens?: number
  lastCachedInputTokens?: number
  lastOutputTokens?: number
  lastReasoningOutputTokens?: number
  toolUses?: number
  durationMs?: number
  compactsAutomatically: boolean
}

export interface ContextWindowUpdatedEntry extends TranscriptEntryBase {
  kind: "context_window_updated"
  usage: ContextWindowUsageSnapshot
}

export interface CompactBoundaryEntry extends TranscriptEntryBase {
  kind: "compact_boundary"
}

export interface CompactSummaryEntry extends TranscriptEntryBase {
  kind: "compact_summary"
  summary: string
}

export interface ContextClearedEntry extends TranscriptEntryBase {
  kind: "context_cleared"
}

export interface InterruptedEntry extends TranscriptEntryBase {
  kind: "interrupted"
}

export interface ToolSummaryState {
  /** Absent on legacy summaries whose full details are still on disk. */
  summaryOnly?: boolean
  pending?: boolean
  incomplete?: boolean
}

export interface ToolSummaryEntry extends TranscriptEntryBase, ToolSummaryState {
  kind: "tool_summary"
  toolId: string
  toolKind: NormalizedToolCall["toolKind"]
  toolName: string
  isError?: boolean
}

export type TranscriptEntry =
  | UserPromptEntry
  | SystemInitEntry
  | AccountInfoEntry
  | AssistantTextEntry
  | ToolCallEntry
  | ToolResultEntry
  | ResultEntry
  | StatusEntry
  | ContextWindowUpdatedEntry
  | CompactBoundaryEntry
  | CompactSummaryEntry
  | ContextClearedEntry
  | InterruptedEntry
  | ToolSummaryEntry

export interface HydratedToolCallBase<TKind extends string, TInput, TResult> {
  id: string
  messageId?: string
  hidden?: boolean
  kind: "tool"
  toolKind: TKind
  toolName: string
  toolId: string
  input: TInput
  result?: TResult
  rawResult?: unknown
  isError?: boolean
  timestamp: string
}

export interface AskUserQuestionToolResult {
  answers: AskUserQuestionAnswerMap
  discarded?: boolean
}

export interface ExitPlanModeToolResult {
  confirmed?: boolean
  clearContext?: boolean
  message?: string
  discarded?: boolean
}

export type HydratedAskUserQuestionToolCall =
  HydratedToolCallBase<"ask_user_question", AskUserQuestionToolCall["input"], AskUserQuestionToolResult>

export type HydratedExitPlanModeToolCall =
  HydratedToolCallBase<"exit_plan_mode", ExitPlanModeToolCall["input"], ExitPlanModeToolResult>

export type HydratedTodoWriteToolCall =
  HydratedToolCallBase<"todo_write", TodoWriteToolCall["input"], unknown>

export type HydratedSkillToolCall =
  HydratedToolCallBase<"skill", SkillToolCall["input"], unknown>

export type HydratedGlobToolCall =
  HydratedToolCallBase<"glob", GlobToolCall["input"], unknown>

export type HydratedGrepToolCall =
  HydratedToolCallBase<"grep", GrepToolCall["input"], unknown>

export type HydratedBashToolCall =
  HydratedToolCallBase<"bash", BashToolCall["input"], unknown>

export type HydratedWebSearchToolCall =
  HydratedToolCallBase<"web_search", WebSearchToolCall["input"], unknown>

export interface ReadFileTextBlock {
  type: "text"
  text: string
}

export interface ReadFileImageBlock {
  type: "image"
  data: string
  mimeType?: string
}

export interface ReadFileToolResult {
  content: string
  blocks?: Array<ReadFileTextBlock | ReadFileImageBlock>
}

export type HydratedReadFileToolCall =
  HydratedToolCallBase<"read_file", ReadFileToolCall["input"], ReadFileToolResult | string>

export type HydratedWriteFileToolCall =
  HydratedToolCallBase<"write_file", WriteFileToolCall["input"], unknown>

export type HydratedEditFileToolCall =
  HydratedToolCallBase<"edit_file", EditFileToolCall["input"], unknown>

export type HydratedDeleteFileToolCall =
  HydratedToolCallBase<"delete_file", DeleteFileToolCall["input"], unknown>

export type HydratedSubagentTaskToolCall =
  HydratedToolCallBase<"subagent_task", SubagentTaskToolCall["input"], unknown>

export type HydratedMcpGenericToolCall =
  HydratedToolCallBase<"mcp_generic", McpGenericToolCall["input"], unknown>

export type HydratedUnknownToolCall =
  HydratedToolCallBase<"unknown_tool", UnknownToolCall["input"], unknown>

export type HydratedToolCall =
  | HydratedAskUserQuestionToolCall
  | HydratedExitPlanModeToolCall
  | HydratedTodoWriteToolCall
  | HydratedSkillToolCall
  | HydratedGlobToolCall
  | HydratedGrepToolCall
  | HydratedBashToolCall
  | HydratedWebSearchToolCall
  | HydratedReadFileToolCall
  | HydratedWriteFileToolCall
  | HydratedEditFileToolCall
  | HydratedDeleteFileToolCall
  | HydratedSubagentTaskToolCall
  | HydratedMcpGenericToolCall
  | HydratedUnknownToolCall

export type HydratedTranscriptMessage =
  | ({ kind: "user_prompt"; sharedAgentTask?: true; scheduleSource?: import("./schedules").ScheduleSource; content: string; attachments?: ChatAttachment[]; steered?: boolean; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "system_init"; model: string; tools: string[]; agents: string[]; slashCommands: string[]; mcpServers: McpServerInfo[]; provider: AgentProvider; id: string; messageId?: string; timestamp: string; hidden?: boolean; debugRaw?: string })
  | ({ kind: "account_info"; accountInfo: AccountInfo; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "assistant_text"; finalAnswer?: boolean; text: string; asyncQuestion?: AsyncQuestionContext; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "result"; success: boolean; cancelled?: boolean; result: string; durationMs: number; costUsd?: number; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "status"; activityKey?: string; status: string; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "context_window_updated"; usage: ContextWindowUsageSnapshot; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "compact_boundary"; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "compact_summary"; summary: string; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "context_cleared"; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "interrupted"; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ kind: "unknown"; json: string; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | (ToolSummaryState & { kind: "tool_summary"; toolId: string; toolKind: NormalizedToolCall["toolKind"]; toolName: string; isError?: boolean; id: string; messageId?: string; timestamp: string; hidden?: boolean })
  | ({ id: string; messageId?: string; hidden?: boolean } & HydratedToolCall)

export interface ChatRuntime {
  runId?: string | null
  chatId: string
  projectId: string
  localPath: string
  title: string
  status: StillOnStatus
  isDraining: boolean
  provider: AgentProvider | null
  lastTurnPreferences: ChatTurnPreferences | null
  planMode: boolean
  sessionToken: string | null
  codexTransport?: CodexTransport | null
}

export interface ChatHistorySnapshot {
  hasOlder: boolean
  olderCursor: string | null
  recentLimit: number
  revision: string
}

export interface ChatSnapshot {
  statistics?: import("./session-statistics").SessionStatistics | null
  runtime: ChatRuntime
  queuedMessages: QueuedChatMessage[]
  messages: TranscriptEntry[]
  history: ChatHistorySnapshot
  availableProviders: ProviderCatalogEntry[]
  /**
   * Answer state for every async question in this chat, keyed by questionKey.
   * Served from the journal so paged-out questions keep their "sent" marker.
   */
  asyncQuestionResponses: AsyncQuestionResponse[]
}

export interface ChatHistoryPage {
  messages: TranscriptEntry[]
  hasOlder: boolean
  olderCursor: string | null
  revision: string
}

export interface ChatToolDetails {
  messages: TranscriptEntry[]
}

export interface StillOnSnapshot {
  sidebar: SidebarData
  chat?: ChatSnapshot | null
}

export interface PendingToolSnapshot {
  toolUseId: string
  toolKind: "ask_user_question" | "exit_plan_mode"
}
