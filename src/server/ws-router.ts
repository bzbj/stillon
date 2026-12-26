import { normalizeSidebarView } from "../shared/sidebar-view"
import { encodeSidebarEnvelope } from "../shared/sidebar-wire"
import { workspaceState, workspaceTopicAllowed, workspaceCommandAllowed } from "./workspace-access"
import type { ClaudeModelPolicyManager } from "./claude-model-policy-manager"
import { mergeQuickCommands } from "../shared/quick-commands"
import { defaultAppearance, mergeAppearance } from "../shared/appearance"
import { ChatStreamEncoder, prepareChatSnapshot, type PreparedChatSnapshot } from "../shared/chat-stream"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ServerWebSocket } from "bun"
import { INITIAL_CHAT_HISTORY_ENTRY_LIMIT } from "../shared/transcript-history"
import { PROTOCOL_VERSION, normalizeDeepSeekPreference, geminiDefaults, agyDefaults, getCodexModelForRole, normalizeClaudePermissionMode, normalizeCodexPermissionMode } from "../shared/types"
import type { ClientEnvelope, ServerEnvelope, SubscriptionTopic } from "../shared/protocol"
import { isClientEnvelope } from "../shared/protocol"
import { SocketTransport, SOCKET_TRANSPORT_READY } from "../shared/socket-transport"
import type { AgentCoordinator } from "./agent"
import type { CodexModelPolicyManager } from "./codex-model-policy-manager"
import type { AppSettingsManager } from "./app-settings"
import type { DiscoveredProject } from "./discovery"
import { EventStore } from "./event-store"
import { openExternal } from "./external-open"
import { KeybindingsManager } from "./keybindings"
import { listLocalDirectories } from "./local-directories"
import { killLocalHttpServer, listLocalHttpServers } from "./local-http-servers"
import { createProjectDirectory, ensureProjectDirectory, getResolvedLocalPath } from "./paths"
import { readProjectQuickActions, writeProjectQuickActions } from "./project-quick-actions"
import { writeStandaloneTranscriptExport } from "./standalone-export"
import { readSubscriptionUsageSnapshot } from "./subscription-usage"
import type { SourceUpgradePromptGenerator } from "./source-upgrade-prompt"
import { TerminalManager } from "./terminal-manager"
import { deriveChatSnapshot, deriveLocalProjectsSnapshot, deriveSidebarData } from "./read-models"
import type {
  AppSettingsPatch,
  AppSettingsSnapshot,
  AgentNetworkConnectionTestResult,
  AgentNetworkDetectionResult,
  AgentNetworkStatus,
  AgentProvider,
  InstalledSkillsSnapshot,
  LlmProviderSnapshot,
  LlmProviderValidationResult,
  SkillInstallResult,
  SkillSearchSnapshot,
  SkillUninstallResult,
  SubscriptionUsageSnapshot,
} from "../shared/types"

function scopedAppSettings(settings: AppSettingsSnapshot, workspaceId?: string): AppSettingsSnapshot {
  if (!workspaceId) return settings
  const only = <T>(values: Record<string, T> | undefined) => Object.fromEntries(Object.entries(values ?? {}).filter(([id]) => id === workspaceId))
  return { ...settings, codexPromptPredictions: false, browserSettingsMigrated: true, defaultProjectId: workspaceId, workspaceCollapsed: only(settings.workspaceCollapsed), workspaceCollapseVersions: only(settings.workspaceCollapseVersions),
    quickCommands: settings.quickCommands ? { ...settings.quickCommands, workspaces: only(settings.quickCommands.workspaces) } : undefined }
}

const SKILL_AGENT_ALIASES = ["universal", "claude-code"] as const

export function normalizeInitialChatHistoryEntryLimit(requestedLimit: number | undefined) {
  if (requestedLimit === undefined || !Number.isFinite(requestedLimit)) {
    return INITIAL_CHAT_HISTORY_ENTRY_LIMIT
  }
  if (requestedLimit <= 0) return 0
  return Math.min(
    INITIAL_CHAT_HISTORY_ENTRY_LIMIT,
    Math.floor(requestedLimit),
  )
}

function isSendToStartingProfilingEnabled() {
  return process.env.STILLON_PROFILE_SEND_TO_STARTING === "1"
}

function logSendToStartingProfile(
  traceId: string | null | undefined,
  startedAt: number | null | undefined,
  stage: string,
  details?: Record<string, unknown>
) {
  if (!traceId || startedAt === undefined || startedAt === null || !isSendToStartingProfilingEnabled()) {
    return
  }

  console.log("[stillon/send->starting][server]", JSON.stringify({
    traceId,
    stage,
    elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
    ...details,
  }))
}

function countSubscriptionsByTopic(ws: ServerWebSocket<ClientState>) {
  let sidebar = 0
  let chat = 0
  let localProjects = 0
  let keybindings = 0
  let appSettings = 0
  let terminal = 0

  for (const topic of ws.data.subscriptions.values()) {
    switch (topic.type) {
      case "sidebar":
        sidebar += 1
        break
      case "chat":
        chat += 1
        break
      case "local-projects":
        localProjects += 1
        break
      case "keybindings":
        keybindings += 1
        break
      case "app-settings":
        appSettings += 1
        break
      case "terminal":
        terminal += 1
        break
    }
  }

  return {
    total: ws.data.subscriptions.size,
    sidebar,
    chat,
    localProjects,
    keybindings,
    appSettings,
    terminal,
  }
}

export interface ClientState {
  sharedTaskOperationId?: string
  fileSource?: string
  canManageSchedules?: boolean
  canReadWorkspaceInbox?: boolean
  chunkTransport?: boolean
  transport?: SocketTransport
  canOpenHostFiles?: boolean
  workspaceId?: string
  remoteOwnerId?: string
  subscriptions: Map<string, SubscriptionTopic>
  snapshotSignatures: Map<string, string>
  chatStreams?: Map<string, ChatStreamEncoder>
  claudeModelPolicySignature?: string
  modelPolicySignature?: string
  protectedDraftChatIds?: Set<string>
}

interface CreateWsRouterArgs {
  schedules?: import("./schedule-service").ScheduleService
  getBrowserPreviewBlockedPorts?: () => number[]
  remoteOperations?: import("./connect/operations").RemoteOperations
  store: EventStore
  agent: AgentCoordinator
  terminals: TerminalManager
  keybindings: KeybindingsManager
  claudeModelPolicy?: ClaudeModelPolicyManager
  codexModelPolicy?: CodexModelPolicyManager
  appSettings?: Pick<AppSettingsManager, "getSnapshot"> & Partial<Pick<AppSettingsManager, "writePatch" | "onChange">>
  llmProvider?: {
    read: () => Promise<LlmProviderSnapshot>
    write: (value: Pick<LlmProviderSnapshot, "provider" | "apiKey" | "model" | "baseUrl">) => Promise<LlmProviderSnapshot>
    validate: (value: Pick<LlmProviderSnapshot, "provider" | "apiKey" | "model" | "baseUrl">) => Promise<LlmProviderValidationResult>
  }
  subscriptionUsage?: {
    read: () => Promise<SubscriptionUsageSnapshot>
  }
  sourceUpgradePrompt?: SourceUpgradePromptGenerator
  agentNetwork?: {
    readStatus: () => AgentNetworkStatus
    detect: () => Promise<AgentNetworkDetectionResult>
    testConnection: (provider: AgentProvider) => Promise<AgentNetworkConnectionTestResult>
  }
  refreshDiscovery: (options?: { force?: boolean }) => Promise<DiscoveredProject[]>
  getDiscoveredProjects: () => DiscoveredProject[]
  isDiscoveryInProgress?: () => boolean
  machineDisplayName: string | (() => string)
}

interface SnapshotBroadcastFilter {
  includeSidebar?: boolean
  includeLocalProjects?: boolean
  includeKeybindings?: boolean
  includeAppSettings?: boolean
  chatIds?: Set<string>
  terminalIds?: Set<string>
}

interface SnapshotComputationCache {
  sidebar?: {
    data: ReturnType<typeof deriveSidebarData>
    signature: string
  }
  preparedChats?: Map<string, PreparedChatSnapshot>
  chatHistories?: Map<string, ReturnType<EventStore["getRecentChatHistory"]>>
}

function getSidebarProjectOrder(store: EventStore) {
  return typeof store.getSidebarProjectOrder === "function"
    ? store.getSidebarProjectOrder()
    : []
}

function sendEnvelope(ws: ServerWebSocket<ClientState>, message: ServerEnvelope) {
  const topic = message.type === "snapshot" ? ws.data.subscriptions.get(message.id) : undefined
  const payload = JSON.stringify(encodeSidebarEnvelope(message, topic?.type === "sidebar" && topic.compactVersion === 1))
  if (ws.data.transport) ws.data.transport.send(payload)
  else ws.send(payload)
  return Buffer.byteLength(payload, "utf8")
}

export function assertSafeSkillSource(source: string) {
  const normalized = source.trim()
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(normalized)) {
    throw new Error("Skill source must be an owner/repo pair.")
  }
  return normalized
}

export function assertSafeSkillId(skillId: string) {
  const normalized = skillId.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(normalized)) {
    throw new Error("Skill id is invalid.")
  }
  return normalized
}

export function getGlobalSkillLockPath() {
  const xdgStateHome = process.env.XDG_STATE_HOME?.trim()
  if (xdgStateHome) {
    return path.join(xdgStateHome, "skills", ".skill-lock.json")
  }
  return path.join(os.homedir(), ".agents", ".skill-lock.json")
}

function asString(value: unknown) {
  return typeof value === "string" ? value : ""
}

export function parseInstalledSkillsLock(parsed: unknown, lockFilePath: string): InstalledSkillsSnapshot {
  const skillsRecord = parsed
    && typeof parsed === "object"
    && "skills" in parsed
    && parsed.skills
    && typeof parsed.skills === "object"
    && !Array.isArray(parsed.skills)
      ? parsed.skills as Record<string, unknown>
      : {}

  const skills = Object.entries(skillsRecord)
    .filter(([, entry]) => entry && typeof entry === "object" && !Array.isArray(entry))
    .map(([name, entry]) => {
      const record = entry as Record<string, unknown>
      return {
        name,
        source: asString(record.source),
        sourceType: asString(record.sourceType),
        sourceUrl: asString(record.sourceUrl),
        skillPath: asString(record.skillPath) || undefined,
        installedAt: asString(record.installedAt),
        updatedAt: asString(record.updatedAt),
        pluginName: asString(record.pluginName) || undefined,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))

  return {
    lockFilePath,
    skills,
  }
}

export async function listInstalledSkills(lockFilePath = getGlobalSkillLockPath()): Promise<InstalledSkillsSnapshot> {
  try {
    return parseInstalledSkillsLock(JSON.parse(await readFile(lockFilePath, "utf8")), lockFilePath)
  } catch {
    return {
      lockFilePath,
      skills: [],
    }
  }
}

export async function searchSkills(query: string, limit = 100): Promise<SkillSearchSnapshot> {
  const normalizedQuery = query.trim()
  if (normalizedQuery.length < 2) {
    return {
      query: normalizedQuery,
      searchType: "fuzzy",
      skills: [],
      count: 0,
      duration_ms: 0,
    }
  }

  const normalizedLimit = Math.max(1, Math.min(100, Math.trunc(limit)))
  const url = new URL("https://skills.sh/api/search")
  url.searchParams.set("q", normalizedQuery)
  url.searchParams.set("limit", String(normalizedLimit))

  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) {
    throw new Error(`Skills search failed with status ${response.status}.`)
  }

  const payload = await response.json() as Partial<SkillSearchSnapshot>
  return {
    query: typeof payload.query === "string" ? payload.query : normalizedQuery,
    searchType: typeof payload.searchType === "string" ? payload.searchType : "fuzzy",
    skills: Array.isArray(payload.skills)
      ? payload.skills
        .filter((skill) => (
          skill
          && typeof skill === "object"
          && typeof skill.id === "string"
          && typeof skill.skillId === "string"
          && typeof skill.name === "string"
          && typeof skill.source === "string"
        ))
        .map((skill) => ({
          id: skill.id,
          skillId: skill.skillId,
          name: skill.name,
          installs: typeof skill.installs === "number" ? skill.installs : 0,
          source: skill.source,
        }))
      : [],
    count: typeof payload.count === "number" ? payload.count : 0,
    duration_ms: typeof payload.duration_ms === "number" ? payload.duration_ms : 0,
  }
}

export function buildInstallSkillCommand(source: string, skillId: string) {
  return [
    process.platform === "win32" ? "npx.cmd" : "npx",
    "skills",
    "add",
    assertSafeSkillSource(source),
    "--skill",
    assertSafeSkillId(skillId),
    "--global",
    "--agent",
    ...SKILL_AGENT_ALIASES,
    "--yes",
  ]
}

export function buildUninstallSkillCommand(skillId: string) {
  return [
    process.platform === "win32" ? "npx.cmd" : "npx",
    "skills",
    "remove",
    assertSafeSkillId(skillId),
    "--global",
    "--agent",
    ...SKILL_AGENT_ALIASES,
    "--yes",
  ]
}

async function runSkillCommand(command: string[]) {
  const cwd = os.homedir()
  const subprocess = Bun.spawn(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      DISABLE_TELEMETRY: process.env.DISABLE_TELEMETRY ?? "1",
    },
  })

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(subprocess.stdout).text(),
    new Response(subprocess.stderr).text(),
    subprocess.exited,
  ])

  if (exitCode !== 0) {
    throw new Error(stderr.trim() || stdout.trim() || `skills CLI exited with code ${exitCode}.`)
  }

  return { cwd, stdout, stderr }
}

export async function installSkill(source: string, skillId: string): Promise<SkillInstallResult> {
  const command = buildInstallSkillCommand(source, skillId)
  const { cwd, stdout, stderr } = await runSkillCommand(command)
  return {
    source: command[3],
    skillId: command[5],
    command,
    cwd,
    stdout,
    stderr,
  }
}

export async function uninstallSkill(skillId: string): Promise<SkillUninstallResult> {
  const command = buildUninstallSkillCommand(skillId)
  const { cwd, stdout, stderr } = await runSkillCommand(command)
  return {
    skillId: command[3],
    command,
    cwd,
    stdout,
    stderr,
  }
}

function ensureSnapshotSignatures(ws: ServerWebSocket<ClientState>) {
  if (!ws.data.snapshotSignatures) {
    ws.data.snapshotSignatures = new Map()
  }

  return ws.data.snapshotSignatures
}

export function createWsRouter({
  store,
  agent,
  terminals,
  keybindings,
  appSettings,
  codexModelPolicy,
  claudeModelPolicy,
  llmProvider,
  subscriptionUsage,
  sourceUpgradePrompt,
  remoteOperations,
  schedules,
  agentNetwork,
  refreshDiscovery,
  getDiscoveredProjects,
  isDiscoveryInProgress,
  machineDisplayName,
  getBrowserPreviewBlockedPorts,
}: CreateWsRouterArgs) {
  function send(ws: ServerWebSocket<ClientState>, message: ServerEnvelope) {
    if (ws.data.remoteOwnerId) remoteOperations?.finish(ws.data.remoteOwnerId, message)
    if (claudeModelPolicy) {
      const snapshot = claudeModelPolicy.getSnapshot()
      const signature = JSON.stringify(snapshot)
      if (ws.data.claudeModelPolicySignature !== signature) {
        ws.data.claudeModelPolicySignature = signature
        message = { ...message, claudeModelPolicy: snapshot }
      }
    }
    if (codexModelPolicy) {
      const snapshot = codexModelPolicy.getSnapshot()
      const signature = JSON.stringify(snapshot)
      if (ws.data.modelPolicySignature !== signature) {
        ws.data.modelPolicySignature = signature
        return sendEnvelope(ws, { ...message, codexModelPolicy: snapshot })
      }
    }
    return sendEnvelope(ws, message)
  }

  const getCurrentMachineDisplayName = typeof machineDisplayName === "function"
    ? machineDisplayName
    : () => machineDisplayName
  const sockets = new Set<ServerWebSocket<ClientState>>()
  let pendingBroadcastTimer: ReturnType<typeof setTimeout> | null = null
  let pendingBroadcastAll = false
  const pendingBroadcastChatIds = new Set<string>()
  const resolvedLlmProvider = llmProvider ?? {
    read: async () => ({
      provider: "openai" as const,
      apiKey: "",
      model: "gpt-5.4-mini",
      baseUrl: "",
      resolvedBaseUrl: "https://api.openai.com/v1",
      enabled: false,
      warning: null,
      filePathDisplay: "~/.stillon/llm-provider.json",
    }),
    write: async ({ provider, apiKey, model, baseUrl }: {
      provider: "openai" | "openrouter" | "custom"
      apiKey: string
      model: string
      baseUrl: string
    }) => ({
      provider,
      apiKey,
      model,
      baseUrl,
      resolvedBaseUrl: provider === "openrouter"
        ? "https://openrouter.ai/api/v1"
        : provider === "custom"
          ? baseUrl
          : "https://api.openai.com/v1",
      enabled: false,
      warning: null,
      filePathDisplay: "~/.stillon/llm-provider.json",
    }),
    validate: async () => ({
      ok: false,
      error: {
        type: "config_error",
        message: "LLM provider validation unavailable.",
      },
    }),
  }
  const resolvedSubscriptionUsage = subscriptionUsage ?? {
    read: readSubscriptionUsageSnapshot,
  }
  const resolvedSourceUpgradePrompt = sourceUpgradePrompt ?? {
    generate: async () => {
      throw new Error("Upgrade prompt generation is unavailable.")
    },
  }
  let fallbackAppSettingsSnapshot: AppSettingsSnapshot = {
    appearance: defaultAppearance(),
    codexTransport: "app-server",
    browserSettingsMigrated: false,
    machineName: "This Machine",
    theme: "system",
    chatSoundPreference: "always",
    chatSoundId: "funk",
    terminal: {
      scrollbackLines: 1_000,
      minColumnWidth: 450,
    },
    editor: {
      preset: "system",
      commandTemplate: "",
    },
    defaultProvider: "last_used",
    providerDefaults: {
      deepseek: normalizeDeepSeekPreference(),
      claude: {
        model: "claude-opus-4-8",
        modelOptions: {
          reasoningEffort: "high",
          contextWindow: "200k",
        },
        permissionMode: "acceptEdits",
      },
      codex: {
        model: getCodexModelForRole("conversation"),
        modelOptions: {
          reasoningEffort: "xhigh",
          fastMode: true,
        },
        permissionMode: "full",
      },
    },
    network: {
      mode: "system",
      httpProxy: "",
      httpsProxy: "",
      allProxy: "",
      noProxy: "localhost,127.0.0.1,::1",
    },
    defaultProjectId: null,
    warning: null,
    filePathDisplay: "~/.stillon/data/settings.json",
  }
  const mergeAppSettingsPatch = (snapshot: AppSettingsSnapshot, patch: AppSettingsPatch): AppSettingsSnapshot => ({
    ...snapshot,
    ...patch,
    appearance: mergeAppearance(snapshot.appearance, patch.appearance),
    quickCommands: mergeQuickCommands(snapshot.quickCommands, patch.quickCommands),
    terminal: {
      ...snapshot.terminal,
      ...patch.terminal,
    },
    editor: {
      ...snapshot.editor,
      ...patch.editor,
    },
    network: {
      ...snapshot.network,
      ...patch.network,
    },
    providerDefaults: {
      ...geminiDefaults(patch.providerDefaults?.gemini?.model ? patch.providerDefaults.gemini : snapshot.providerDefaults.gemini),
      ...agyDefaults(snapshot.providerDefaults.agy, patch.providerDefaults?.agy),
      deepseek: normalizeDeepSeekPreference({ ...snapshot.providerDefaults.deepseek, ...patch.providerDefaults?.deepseek, modelOptions: { ...snapshot.providerDefaults.deepseek?.modelOptions, ...patch.providerDefaults?.deepseek?.modelOptions } }),
      claude: {
        ...snapshot.providerDefaults.claude,
        ...patch.providerDefaults?.claude,
        permissionMode: normalizeClaudePermissionMode(
          patch.providerDefaults?.claude?.permissionMode ?? snapshot.providerDefaults.claude.permissionMode
        ),
        modelOptions: {
          ...snapshot.providerDefaults.claude.modelOptions,
          ...patch.providerDefaults?.claude?.modelOptions,
        },
      },
      codex: {
        ...snapshot.providerDefaults.codex,
        ...patch.providerDefaults?.codex,
        permissionMode: normalizeCodexPermissionMode(
          patch.providerDefaults?.codex?.permissionMode ?? snapshot.providerDefaults.codex.permissionMode
        ),
        modelOptions: {
          ...snapshot.providerDefaults.codex.modelOptions,
          ...patch.providerDefaults?.codex?.modelOptions,
        },
      },
    },
  })
  const resolvedAppSettings = {
    getSnapshot: () => appSettings?.getSnapshot() ?? fallbackAppSettingsSnapshot,
    writePatch: async (patch: AppSettingsPatch) => {
      if (appSettings?.writePatch) return await appSettings.writePatch(patch)
      fallbackAppSettingsSnapshot = mergeAppSettingsPatch(appSettings?.getSnapshot() ?? fallbackAppSettingsSnapshot, patch)
      return fallbackAppSettingsSnapshot
    },
    onChange: (listener: (snapshot: AppSettingsSnapshot) => void) => appSettings?.onChange?.(listener) ?? (() => {}),
  }
  const resolvedAgentNetwork = agentNetwork ?? {
    readStatus: () => ({
      mode: resolvedAppSettings.getSnapshot().network.mode,
      source: "system" as const,
      sourceLabel: "System network or VPN routing",
      effectiveProxy: [],
      restartRequired: false,
    }),
    detect: async () => ({
      status: "unsupported" as const,
      platform: process.platform,
      sourceLabel: "System proxy",
      settings: null,
      message: "Automatic proxy detection is unavailable.",
      pacUrlDetected: false,
    }),
    testConnection: async (provider: AgentProvider) => ({
      ok: false,
      provider,
      targetLabel: provider === "claude" ? "Claude API" : "Codex / ChatGPT",
      sourceLabel: "System network or VPN routing",
      proxy: null,
      durationMs: 0,
      errorCode: "http_failed" as const,
      message: "Network diagnostics are unavailable.",
    }),
  }
  let agentNetworkRestartRequired = false

  function getProtectedChatIds() {
    const activeStatuses = agent.getActiveStatuses()
    const drainingChatIds = typeof agent.getDrainingChatIds === "function"
      ? agent.getDrainingChatIds()
      : new Set<string>()
    return new Set([
      ...activeStatuses.keys(),
      ...drainingChatIds.values(),
    ])
  }

  function getProtectedDraftChatIds(extraSockets?: Iterable<ServerWebSocket<ClientState>>) {
    const protectedChatIds = new Set<string>()

    for (const socket of sockets) {
      for (const chatId of socket.data.protectedDraftChatIds ?? []) {
        protectedChatIds.add(chatId)
      }
    }

    for (const socket of extraSockets ?? []) {
      for (const chatId of socket.data.protectedDraftChatIds ?? []) {
        protectedChatIds.add(chatId)
      }
    }

    return protectedChatIds
  }

  async function maybePruneStaleEmptyChats(extraSockets?: Iterable<ServerWebSocket<ClientState>>) {
    const startedAt = performance.now()
    const activeChatIds = getProtectedChatIds()
    const protectedDraftChatIds = getProtectedDraftChatIds(extraSockets)
    const prunedChatIds = await store.pruneStaleEmptyChats?.({
      activeChatIds,
      protectedChatIds: protectedDraftChatIds,
    })
    if (isSendToStartingProfilingEnabled()) {
      console.log("[stillon/send->starting][server]", JSON.stringify({
        stage: "ws.prune_stale_empty_chats",
        elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
        activeChatCount: activeChatIds.size,
        protectedDraftChatCount: protectedDraftChatIds.size,
        prunedCount: prunedChatIds?.length ?? 0,
        totalChatCount: store.state.chatsById.size,
        totalProjectCount: store.state.projectsById.size,
      }))
    }
  }

  function shouldIncludeTopic(topic: SubscriptionTopic, filter?: SnapshotBroadcastFilter) {
    if (!filter) {
      return true
    }

    if (topic.type === "codex-model-policy" || topic.type === "claude-model-policy") return false

    if (topic.type === "sidebar") {
      return Boolean(filter.includeSidebar)
    }
    if (topic.type === "local-projects") {
      return Boolean(filter.includeLocalProjects)
    }
    if (topic.type === "keybindings") {
      return Boolean(filter.includeKeybindings)
    }
    if (topic.type === "app-settings") {
      return Boolean(filter.includeAppSettings)
    }
    if (topic.type === "chat") {
      return filter.chatIds?.has(topic.chatId) ?? false
    }
    if (topic.type === "terminal") {
      return filter.terminalIds?.has(topic.terminalId) ?? false
    }

    return true
  }

  function getSidebarSnapshotCacheEntry(cache?: SnapshotComputationCache) {
    if (cache?.sidebar) {
      return cache.sidebar
    }

    const startedAt = performance.now()
    const data = deriveSidebarData(store.state, agent.getActiveStatuses(), {
      sidebarProjectOrder: getSidebarProjectOrder(store),
      drainingChatIds: agent.getDrainingChatIds(),
    })
    if (isSendToStartingProfilingEnabled()) {
      const totalChats = data.projectGroups.reduce((count, group) => count + group.chats.length, 0)
      console.log("[stillon/send->starting][server]", JSON.stringify({
        stage: "ws.sidebar_snapshot_built",
        elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
        projectGroupCount: data.projectGroups.length,
        chatCount: totalChats,
        totalChatCount: store.state.chatsById.size,
        totalProjectCount: store.state.projectsById.size,
      }))
    }

    const sidebar = {
      data,
      signature: JSON.stringify({
        type: "sidebar" as const,
        data,
      }),
    }

    if (cache) {
      cache.sidebar = sidebar
    }

    return sidebar
  }

  async function createEnvelope(
    id: string,
    topic: SubscriptionTopic,
    cache?: SnapshotComputationCache,
    workspaceId?: string,
  ): Promise<ServerEnvelope> {
    if (topic.type === "project-schedules") {
      if (!schedules) throw new Error("Schedules are unavailable")
      return { v: PROTOCOL_VERSION, type: "snapshot", id, snapshot: { type: "project-schedules", data: schedules.snapshot(topic.projectId) } }
    }
    if (topic.type === "claude-model-policy") {
      if (!claudeModelPolicy) throw new Error("Claude model configuration is unavailable")
      return { v: PROTOCOL_VERSION, type: "snapshot", id,
        snapshot: { type: "claude-model-policy", data: claudeModelPolicy.getSnapshot() } }
    }

    if (topic.type === "codex-model-policy") {
      if (!codexModelPolicy) throw new Error("Runtime model configuration is unavailable")
      return { v: PROTOCOL_VERSION, type: "snapshot", id,
        snapshot: { type: "codex-model-policy", data: codexModelPolicy.getSnapshot() } }
    }

    if (topic.type === "sidebar") {
      const sidebar = topic.view ? { data: deriveSidebarData(workspaceId ? workspaceState(store.state, workspaceId) : store.state, agent.getActiveStatuses(), {
        view: topic.view, sidebarProjectOrder: getSidebarProjectOrder(store), drainingChatIds: agent.getDrainingChatIds(),
      }) } : getSidebarSnapshotCacheEntry(cache)
      return {
        v: PROTOCOL_VERSION,
        type: "snapshot",
        id,
        snapshot: {
          type: "sidebar",
          data: workspaceId && !topic.view ? { projectGroups: deriveSidebarData(workspaceState(store.state, workspaceId), agent.getActiveStatuses(), { drainingChatIds: agent.getDrainingChatIds() }).projectGroups } : sidebar.data,
        },
      }
    }

    if (topic.type === "local-projects") {
      const discoveredProjects = getDiscoveredProjects()
      const snapshot = deriveLocalProjectsSnapshot(workspaceId ? workspaceState(store.state, workspaceId) : store.state, workspaceId ? [] : discoveredProjects, getCurrentMachineDisplayName())
      const data = isDiscoveryInProgress
        ? { ...snapshot, isDiscovering: isDiscoveryInProgress() }
        : snapshot

      return {
        v: PROTOCOL_VERSION,
        type: "snapshot",
        id,
        snapshot: {
          type: "local-projects",
          data,
        },
      }
    }

    if (topic.type === "keybindings") {
      return {
        v: PROTOCOL_VERSION,
        type: "snapshot",
        id,
        snapshot: {
          type: "keybindings",
          data: keybindings.getSnapshot(),
        },
      }
    }

    if (topic.type === "app-settings") {
      return {
        v: PROTOCOL_VERSION,
        type: "snapshot",
        id,
        snapshot: {
          type: "app-settings",
          data: scopedAppSettings(resolvedAppSettings.getSnapshot(), workspaceId),
        },
      }
    }

    if (topic.type === "terminal") {
      return {
        v: PROTOCOL_VERSION,
        type: "snapshot",
        id,
        snapshot: {
          type: "terminal",
          data: terminals.getSnapshot(topic.terminalId),
        },
      }
    }

    const chat = store.state.chatsById.get(topic.chatId)
    if (!chat || chat.deletedAt) {
      return {
        v: PROTOCOL_VERSION,
        type: "snapshot",
        id,
        snapshot: {
          type: "chat",
          data: null,
        },
      }
    }

    const recentLimit = normalizeInitialChatHistoryEntryLimit(topic.recentLimit)
    const cacheKey = `${topic.chatId}:${recentLimit}`
    let transcriptPromise = cache?.chatHistories?.get(cacheKey)
    if (!transcriptPromise) {
      transcriptPromise = store.getRecentChatHistory(topic.chatId, recentLimit)
      if (cache) {
        cache.chatHistories ??= new Map()
        cache.chatHistories.set(cacheKey, transcriptPromise)
      }
    }
    const transcript = await transcriptPromise

    return {
      v: PROTOCOL_VERSION,
      type: "snapshot",
      id,
      snapshot: {
        type: "chat",
        data: deriveChatSnapshot(
          store.state,
          agent.getActiveStatuses(),
          agent.getDrainingChatIds(),
          topic.chatId,
          () => transcript,
          agent.getSteeringQueuedMessageId?.(topic.chatId) ?? null,
          store.listAsyncQuestionResponses?.(topic.chatId) ?? [],
          agent.getActiveRunId?.(topic.chatId),
          agent.getAddonProviders?.(),
          store.getPublishedStatistics?.(topic.chatId),
        ),
      },
    }
  }

  async function pushSnapshotsNow(
    ws: ServerWebSocket<ClientState>,
    options?: { skipPrune?: boolean; filter?: SnapshotBroadcastFilter; cache?: SnapshotComputationCache }
  ) {
    const pushStartedAt = performance.now()
    // A subscription added or replaced during an async read belongs to the
    // queued refresh, whose cache is fresh for that subscription.
    const subscriptions = [...ws.data.subscriptions]
    if (!options?.skipPrune) {
      await maybePruneStaleEmptyChats([ws])
    }
    const snapshotSignatures = ensureSnapshotSignatures(ws)
    let sentCount = 0
    let skippedCount = 0
    for (const [id, topic] of subscriptions) {
      if (ws.data.subscriptions.get(id) !== topic || !shouldIncludeTopic(topic, options?.filter)) {
        continue
      }
      const envelopeStartedAt = performance.now()
      if (ws.data.workspaceId && !workspaceTopicAllowed(topic, ws.data.workspaceId, store.state, terminals)) continue
      const envelope = await createEnvelope(id, topic, options?.cache, ws.data.workspaceId)
      const createdAt = performance.now()
      if (ws.data.subscriptions.get(id) !== topic) continue
      if (envelope.type !== "snapshot") continue
      if (topic.type === "chat" && topic.streamVersion === 1 && typeof topic.streamId === "string"
        && topic.streamId.length <= 128 && envelope.snapshot.type === "chat") {
        const streams = ws.data.chatStreams ??= new Map()
        let encoder = streams.get(id)
        if (!encoder && streams.size < 4) {
          encoder = new ChatStreamEncoder(topic.streamId)
          streams.set(id, encoder)
        }
        if (encoder) {
          const key = `${topic.chatId}:${normalizeInitialChatHistoryEntryLimit(topic.recentLimit)}`
          const prepared = options?.cache?.preparedChats?.get(key) ?? prepareChatSnapshot(envelope.snapshot.data)
          if (options?.cache) (options.cache.preparedChats ??= new Map()).set(key, prepared)
          const frame = encoder.encode(prepared)
          if (frame) {
            if (frame.type === "snapshot") send(ws, { ...envelope, snapshot: { type: "chat", data: frame.data }, stream: frame.stream })
            else send(ws, { v: PROTOCOL_VERSION, id, ...frame })
          }
          continue
        }
      }
      const signature = topic.type === "sidebar" && !topic.view && !ws.data.workspaceId
        ? getSidebarSnapshotCacheEntry(options?.cache).signature
        : JSON.stringify(envelope.snapshot)
      const signatureReadyAt = topic.type === "sidebar" && !ws.data.workspaceId ? createdAt : performance.now()
      if (snapshotSignatures.get(id) === signature) {
        skippedCount += 1
        continue
      }
      snapshotSignatures.set(id, signature)
      if (topic.type === "chat" && envelope.snapshot.type === "chat" && envelope.snapshot.data?.runtime.status === "starting") {
        const profile = agent.getActiveTurnProfile(topic.chatId)
        logSendToStartingProfile(profile?.traceId, profile?.startedAt, "ws.snapshot_sent", {
          chatId: topic.chatId,
          status: envelope.snapshot.data.runtime.status,
          messageCount: envelope.snapshot.data.messages.length,
          buildMs: Number((createdAt - envelopeStartedAt).toFixed(1)),
          signatureMs: Number((signatureReadyAt - createdAt).toFixed(1)),
          signatureBytes: signature.length,
        })
      }
      const payloadBytes = send(ws, envelope)
      sentCount += 1
      if (topic.type === "chat" && envelope.snapshot.type === "chat" && envelope.snapshot.data?.runtime.status === "starting") {
        const profile = agent.getActiveTurnProfile(topic.chatId)
        logSendToStartingProfile(profile?.traceId, profile?.startedAt, "ws.snapshot_send_completed", {
          chatId: topic.chatId,
          payloadBytes,
        })
      }
    }
    if (isSendToStartingProfilingEnabled()) {
      console.log("[stillon/send->starting][server]", JSON.stringify({
        stage: "ws.push_snapshots_completed",
        elapsedMs: Number((performance.now() - pushStartedAt).toFixed(1)),
        skipPrune: Boolean(options?.skipPrune),
        sentCount,
        skippedCount,
        ...countSubscriptionsByTopic(ws),
      }))
    }
  }

  // At most one in-flight and one coalesced refresh per connection. This also
  // prevents async history reads from publishing revisions out of order.
  const pushes = new WeakMap<ServerWebSocket<ClientState>, Promise<void>>()
  const refreshPending = new WeakSet<ServerWebSocket<ClientState>>()
  function pushSnapshots(ws: ServerWebSocket<ClientState>, options?: Parameters<typeof pushSnapshotsNow>[1]): Promise<void> {
    const running = pushes.get(ws)
    if (running) { refreshPending.add(ws); return running }
    const operation = (async () => {
      try {
        await pushSnapshotsNow(ws, options)
        // Never carry an earlier broadcast's shared cache into queued work.
        while (refreshPending.delete(ws)) await pushSnapshotsNow(ws, { skipPrune: true })
      } finally { pushes.delete(ws); refreshPending.delete(ws) }
    })()
    pushes.set(ws, operation)
    return operation
  }

  async function broadcastSnapshots() {
    const startedAt = performance.now()
    const audience = [...sockets]
    const cache: SnapshotComputationCache = {}
    // Enqueue every connection before awaiting reads. A busy connection must
    // not delay another or extend this cache's lifetime to newly joined clients.
    await Promise.all(audience.map((ws) => pushSnapshots(ws, { skipPrune: true, cache })))
    if (isSendToStartingProfilingEnabled()) {
      console.log("[stillon/send->starting][server]", JSON.stringify({
        stage: "ws.broadcast_snapshots_completed",
        elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
        pruneMs: 0,
        socketCount: audience.length,
        totalChatCount: store.state.chatsById.size,
        totalProjectCount: store.state.projectsById.size,
      }))
    }
  }

  async function broadcastFilteredSnapshots(filter: SnapshotBroadcastFilter) {
    const startedAt = performance.now()
    const audience = [...sockets]
    const cache: SnapshotComputationCache = {}
    await Promise.all(audience.map((ws) => pushSnapshots(ws, { skipPrune: true, filter, cache })))
    if (isSendToStartingProfilingEnabled()) {
      console.log("[stillon/send->starting][server]", JSON.stringify({
        stage: "ws.broadcast_filtered_snapshots_completed",
        elapsedMs: Number((performance.now() - startedAt).toFixed(1)),
        socketCount: audience.length,
        includeSidebar: Boolean(filter.includeSidebar),
        chatCount: filter.chatIds?.size ?? 0,
      }))
    }
  }

  function scheduleBroadcast() {
    pendingBroadcastAll = true
    pendingBroadcastChatIds.clear()
    if (pendingBroadcastTimer) {
      return
    }
    pendingBroadcastTimer = setTimeout(() => {
      pendingBroadcastTimer = null
      const shouldBroadcastAll = pendingBroadcastAll
      const chatIds = new Set(pendingBroadcastChatIds)
      pendingBroadcastAll = false
      pendingBroadcastChatIds.clear()
      if (shouldBroadcastAll) {
        void broadcastSnapshots()
        return
      }
      if (chatIds.size > 0) {
        void broadcastFilteredSnapshots({
          includeSidebar: true,
          chatIds,
        })
      }
    }, 16)
  }

  function scheduleChatStateBroadcast(chatId: string) {
    if (!pendingBroadcastAll) {
      pendingBroadcastChatIds.add(chatId)
    }
    if (pendingBroadcastTimer) {
      return
    }
    pendingBroadcastTimer = setTimeout(() => {
      pendingBroadcastTimer = null
      const shouldBroadcastAll = pendingBroadcastAll
      const chatIds = new Set(pendingBroadcastChatIds)
      pendingBroadcastAll = false
      pendingBroadcastChatIds.clear()
      if (shouldBroadcastAll) {
        void broadcastSnapshots()
        return
      }
      if (chatIds.size > 0) {
        void broadcastFilteredSnapshots({
          includeSidebar: true,
          chatIds,
        })
      }
    }, 16)
  }

  async function broadcastChatAndSidebar(chatId: string) {
    await broadcastFilteredSnapshots({
      includeSidebar: true,
      chatIds: new Set([chatId]),
    })
  }

  async function broadcastChatStateImmediately(chatId: string) {
    await broadcastChatAndSidebar(chatId)
  }

  function broadcastError(message: string) {
    for (const ws of sockets) {
      if (ws.data.workspaceId) continue
      send(ws, {
        v: PROTOCOL_VERSION,
        type: "error",
        message,
      })
    }
  }

  async function pushTerminalSnapshot(terminalId: string) {
    for (const ws of sockets) {
      const snapshotSignatures = ensureSnapshotSignatures(ws)
      for (const [id, topic] of ws.data.subscriptions.entries()) {
        if (topic.type !== "terminal" || topic.terminalId !== terminalId) continue
        const envelope = await createEnvelope(id, topic, undefined, ws.data.workspaceId)
        if (envelope.type !== "snapshot") continue
        const signature = JSON.stringify(envelope.snapshot)
        if (snapshotSignatures.get(id) === signature) continue
        snapshotSignatures.set(id, signature)
        send(ws, envelope)
      }
    }
  }

  function pushWorkspaceChange(chatId: string) {
    for (const ws of sockets) {
      if (!ws.data.canReadWorkspaceInbox || ws.data.workspaceId) continue
      for (const [id, topic] of ws.data.subscriptions) {
        if (topic.type !== "chat" || topic.chatId !== chatId || topic.workspaceEvents !== 1) continue
        // A stale socket must never affect a task receipt or consent change.
        try { sendEnvelope(ws, { v: PROTOCOL_VERSION, type: "event", id, event: { type: "workspace.changed" } }) }
        catch { /* The owner will refresh when the chat reconnects. */ }
      }
    }
  }

  function pushTerminalEvent(terminalId: string, event: import("../shared/protocol").TerminalEvent) {
    for (const ws of sockets) {
      for (const [id, topic] of ws.data.subscriptions.entries()) {
        if (topic.type !== "terminal" || topic.terminalId !== terminalId) continue
        send(ws, {
          v: PROTOCOL_VERSION,
          type: "event",
          id,
          event,
        })
      }
    }
  }

  const disposeTerminalEvents = terminals.onEvent((event) => {
    pushTerminalEvent(event.terminalId, event)
  })

  const disposeKeybindingEvents = keybindings.onChange(() => {
    void (async () => {
      for (const ws of sockets) {
        const snapshotSignatures = ensureSnapshotSignatures(ws)
        for (const [id, topic] of ws.data.subscriptions.entries()) {
          if (topic.type !== "keybindings") continue
          const envelope = await createEnvelope(id, topic, undefined, ws.data.workspaceId)
          if (envelope.type !== "snapshot") continue
          const signature = JSON.stringify(envelope.snapshot)
          if (snapshotSignatures.get(id) === signature) continue
          snapshotSignatures.set(id, signature)
          send(ws, envelope)
        }
      }
    })().catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      console.error("[ws-router] failed to push keybindings snapshot", error)
      broadcastError(message)
    })
  })

  const disposeAppSettingsEvents = resolvedAppSettings.onChange((settings) => {
    if (!settings.codexPromptPredictions) agent.clearPromptPredictions?.()
    void (async () => {
      for (const ws of sockets) {
        const snapshotSignatures = ensureSnapshotSignatures(ws)
        for (const [id, topic] of ws.data.subscriptions.entries()) {
          if (topic.type !== "app-settings" && topic.type !== "local-projects") continue
          const envelope = await createEnvelope(id, topic, undefined, ws.data.workspaceId)
          if (envelope.type !== "snapshot") continue
          const signature = JSON.stringify(envelope.snapshot)
          if (snapshotSignatures.get(id) === signature) continue
          snapshotSignatures.set(id, signature)
          send(ws, envelope)
        }
      }
    })().catch((error) => {
      const message = error instanceof Error ? error.message : String(error)
      console.error("[ws-router] failed to push app settings snapshot", error)
      broadcastError(message)
    })
  })

  const disposeClaudeModelPolicyEvents = claudeModelPolicy?.onChange(() => {
    void broadcastSnapshots().catch((error: unknown) => broadcastError(String(error)))
  })

  const disposeModelPolicyEvents = codexModelPolicy?.onChange(() => {
    void broadcastSnapshots().catch((error: unknown) => {
      broadcastError(error instanceof Error ? error.message : String(error))
    })
  })

  agent.setBackgroundErrorReporter?.(broadcastError)

  function resolveChatProject(chatId: string) {
    const chat = store.getChat(chatId)
    if (!chat) throw new Error("Chat not found")
    const project = store.getProject(chat.projectId)
    if (!project) throw new Error("Workspace not found")
    return { chat, project }
  }

  async function handleCommand(ws: ServerWebSocket<ClientState>, message: Extract<ClientEnvelope, { type: "command" }>) {
    const { command, id } = message
    try {
      if (ws.data.remoteOwnerId && ["browser.killLocalHttpServer", "system.openExternal",
        "settings.generateSourceUpgradePrompt"].includes(command.type)) throw new Error("This action is available only on the computer itself.")
      switch (command.type) {
        case "system.ping": {
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          return
        }
        case "browser.listLocalHttpServers": {
          const project = command.projectId ? store.getProject(command.projectId) : null
          const result = await listLocalHttpServers({
            projectPath: project?.localPath,
            projectTerminalRootPids: project ? terminals.getRootPidsByCwd(project.localPath) : [],
          })
          const blocked = getBrowserPreviewBlockedPorts?.() ?? []
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: result.filter(server => !blocked.includes(server.port)) })
          return
        }
        case "browser.killLocalHttpServer": {
          const result = await killLocalHttpServer(command.port)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "filesystem.listDirectories": {
          const result = await listLocalDirectories(command.localPath)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "filesystem.resolvePath": {
          const result = getResolvedLocalPath(command.localPath)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "project.readQuickActions": {
          const project = store.getProject(command.projectId)
          if (!project) {
            throw new Error("Workspace not found")
          }
          const result = await readProjectQuickActions(project.localPath)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "project.writeQuickActions": {
          const project = store.getProject(command.projectId)
          if (!project) {
            throw new Error("Workspace not found")
          }
          const result = await writeProjectQuickActions(project.localPath, command.quickActions)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "settings.readKeybindings": {
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: keybindings.getSnapshot() })
          return
        }
        case "settings.writeKeybindings": {
          const snapshot = await keybindings.write(command.bindings)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: snapshot })
          return
        }
        case "settings.readClaudeModelPolicy":
        case "settings.discoverClaudeModels":
        case "settings.applyClaudeModelSelection": {
          if (!claudeModelPolicy) throw new Error("Claude model configuration is unavailable")
          const result = command.type === "settings.discoverClaudeModels"
            ? await claudeModelPolicy.discover()
            : command.type === "settings.applyClaudeModelSelection"
              ? await claudeModelPolicy.apply(command.selection)
              : claudeModelPolicy.getSnapshot()
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "settings.readCodexModelPolicy":
        case "settings.syncCodexModels":
        case "settings.refreshCodexModelPolicy":
        case "settings.discoverCodexModels":
        case "settings.applyCodexModelSelection":
        case "settings.restoreCodexModelPolicy": {
          if (!codexModelPolicy) throw new Error("Runtime model configuration is unavailable")
          const result = command.type === "settings.syncCodexModels"
            ? await codexModelPolicy.syncModels(command.force === true)
            : command.type === "settings.discoverCodexModels"
              ? await codexModelPolicy.discover()
              : command.type === "settings.applyCodexModelSelection"
                ? await codexModelPolicy.applySelection(command.selection)
                : command.type === "settings.refreshCodexModelPolicy"
                  ? await codexModelPolicy.refresh()
                  : command.type === "settings.restoreCodexModelPolicy"
                    ? await codexModelPolicy.restore(command.target)
                    : codexModelPolicy.getSnapshot()
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "settings.readAppSettings": {
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: scopedAppSettings(resolvedAppSettings.getSnapshot(), ws.data.workspaceId) })
          return
        }
        case "settings.writeAppSettingsPatch": {
          if ("codexPromptPredictions" in command.patch && !ws.data.canManageSchedules) throw new Error("OWNER_ONLY")
          const previousNetwork = resolvedAppSettings.getSnapshot().network
          const updatedSettings = await resolvedAppSettings.writePatch(command.patch)
          const snapshot = scopedAppSettings(updatedSettings, ws.data.workspaceId)
          if (command.patch.network && JSON.stringify(previousNetwork) !== JSON.stringify(snapshot.network)) {
            agentNetworkRestartRequired = true
          }
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: snapshot })
          return
        }
        case "settings.readAgentNetworkStatus": {
          send(ws, {
            v: PROTOCOL_VERSION,
            type: "ack",
            id,
            result: { ...resolvedAgentNetwork.readStatus(), restartRequired: agentNetworkRestartRequired },
          })
          return
        }
        case "settings.detectSystemProxy": {
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: await resolvedAgentNetwork.detect() })
          return
        }
        case "settings.testAgentNetworkConnection": {
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: await resolvedAgentNetwork.testConnection(command.provider) })
          return
        }
        case "settings.restartAgentSessions": {
          const result = agent.restartSessions()
          agentNetworkRestartRequired = false
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "settings.readLlmProvider": {
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: await resolvedLlmProvider.read() })
          return
        }
        case "settings.readSubscriptionUsage": {
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: await resolvedSubscriptionUsage.read() })
          return
        }
        case "settings.generateSourceUpgradePrompt": {
          const result = await resolvedSourceUpgradePrompt.generate({ targetTag: command.targetTag })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        // Cached web clients must never start discovery, preparation or installation.
        case "settings.readManagedUpdateStatus":
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: { enabled: false, channel: "package" } })
          return
        case "settings.setUpdateAutoDownload":
        case "settings.requestManagedUpdate":
          throw new Error("Web updates are disabled. Download the installer from https://stillon.cc/setup/")
        case "settings.writeLlmProvider": {
          const snapshot = await resolvedLlmProvider.write({
            provider: command.provider,
            apiKey: command.apiKey,
            model: command.model,
            baseUrl: command.baseUrl,
          })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: snapshot })
          return
        }
        case "settings.validateLlmProvider": {
          const result = await resolvedLlmProvider.validate({
            provider: command.provider,
            apiKey: command.apiKey,
            model: command.model,
            baseUrl: command.baseUrl,
          })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "skills.search": {
          const snapshot = await searchSkills(command.query, command.limit)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: snapshot })
          return
        }
        case "skills.install": {
          const result = await installSkill(command.source, command.skillId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "skills.uninstall": {
          const result = await uninstallSkill(command.skillId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "skills.listInstalled": {
          const result = await listInstalledSkills()
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "project.open": {
          await ensureProjectDirectory(command.localPath)
          const project = await store.openProject(command.localPath)
          void refreshDiscovery({ force: true })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: { projectId: project.id } })
          break
        }
        case "project.create": {
          await createProjectDirectory(command.localPath)
          const project = await store.openProject(command.localPath, command.title)
          void refreshDiscovery({ force: true })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: { projectId: project.id } })
          break
        }
        case "project.publishIntroduction": {
          await store.setProjectDescription(command.projectId, command.description, command.expected)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastFilteredSnapshots({ includeSidebar: true })
          return
        }
        case "project.rename": {
          await store.renameProjectSidebarTitle(command.projectId, command.title)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastFilteredSnapshots({ includeSidebar: true })
          return
        }
        case "project.remove": {
          await store.removeProject(command.projectId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          break
        }
        case "sidebar.reorderProjectGroups": {
          await store.setSidebarProjectOrder(command.projectIds)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastFilteredSnapshots({ includeSidebar: true })
          return
        }
        case "system.openExternal": {
          if (ws.data.canOpenHostFiles !== true) throw new Error("Download this file or preview it in StillOn. Opening applications is available only on the computer itself.")
          await openExternal(command)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          break
        }
        case "chat.startQuickCommand": {
          if (typeof command.name !== "string" || !command.name.trim() || command.name.length > 100
            || typeof command.content !== "string" || !command.content.trim() || command.content.length > 50_000) throw new Error("Invalid quick command")
          if (!command.preferences || !["claude", "codex", "deepseek", "gemini", "agy"].includes(command.preferences.provider)
            || typeof command.preferences.model !== "string" || !command.preferences.model.trim()) throw new Error("Invalid quick command preferences")
          const chat = await store.createChat(command.projectId)
          await store.renameChat(chat.id, command.name)
          let result: { chatId: string; error?: string; promptSaved?: boolean } = { chatId: chat.id }
          try {
            await agent.send({ ...command.preferences, modelOptions: { [command.preferences.provider]: command.preferences.modelOptions }, type: "chat.send", chatId: chat.id, content: command.content }, { schedules: ws.data.canManageSchedules === true })
          } catch (error) {
            result = { chatId: chat.id, error: error instanceof Error ? error.message : "Unable to start the agent.", promptSaved: await store.hasMessages(chat.id) }
          }
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          await broadcastChatAndSidebar(chat.id)
          return
        }
        case "chat.create": {
          const chat = await store.createChat(command.projectId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: { chatId: chat.id } })
          await broadcastChatAndSidebar(chat.id)
          return
        }
        case "chat.fork": {
          const result = await agent.forkChat(command.chatId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          await broadcastFilteredSnapshots({ includeSidebar: true })
          return
        }
        case "chat.pin": {
          await store.setChatPinned(command.chatId, command.pinned)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastFilteredSnapshots({ includeSidebar: true })
          return
        }
        case "chat.rename": {
          await store.renameChat(command.chatId, command.title)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "chat.archive": {
          await store.archiveChat(command.chatId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastFilteredSnapshots({ includeSidebar: true })
          return
        }
        case "chat.unarchive": {
          await store.unarchiveChat(command.chatId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "chat.delete": {
          await agent.cancel(command.chatId)
          await agent.closeChat(command.chatId)
          await store.deleteChat(command.chatId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastFilteredSnapshots({ includeSidebar: true })
          return
        }
        case "chat.markRead": {
          await store.setChatReadState(command.chatId, false)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "chat.setDraftProtection": {
          ws.data.protectedDraftChatIds = new Set(command.chatIds)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          break
        }
        case "chat.send": {
          const result = await agent.send(command, {
            schedules: ws.data.canManageSchedules === true, fileSource: ws.data.fileSource,
            sharedAgentTask: Boolean(ws.data.sharedTaskOperationId),
          })
          const profile = command.clientTraceId && result.chatId
            ? agent.getActiveTurnProfile(result.chatId)
            : null
          logSendToStartingProfile(profile?.traceId ?? command.clientTraceId, profile?.startedAt, "ws.chat_send_ack", {
            chatId: result.chatId ?? null,
          })
          const payloadBytes = send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          logSendToStartingProfile(profile?.traceId ?? command.clientTraceId, profile?.startedAt, "ws.chat_send_ack_completed", {
            chatId: result.chatId ?? null,
            payloadBytes,
          })
          return
        }
        case "chat.cancel": {
          if (ws.data.workspaceId && command.runId && command.runId !== agent.getActiveRunId(command.chatId))
            throw new Error("RUN_UNAVAILABLE")
          await agent.cancel(command.chatId, { runId: command.runId })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          return
        }
        case "chat.stopDraining": {
          await agent.stopDraining(command.chatId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          return
        }
        case "chat.exportStandalone": {
          const { chat, project } = resolveChatProject(command.chatId)
          const result = await writeStandaloneTranscriptExport({
            chatId: chat.id,
            title: chat.title,
            localPath: project.localPath,
            theme: command.theme,
            attachmentMode: command.attachmentMode,
            messages: await store.readAllMessages(command.chatId),
            asyncQuestionResponses: store.listAsyncQuestionResponses(command.chatId),
          })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "chat.loadHistory": {
          const chat = store.getChat(command.chatId)
          if (!chat) throw new Error("Chat not found")
          const page = await store.getMessagesPageBefore(command.chatId, command.beforeCursor, command.limit)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: page })
          return
        }
        case "chat.loadToolDetails": {
          const chat = store.getChat(command.chatId)
          if (!chat) throw new Error("Chat not found")
          const result = await store.getToolDetails(command.chatId, command.toolIds)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "chat.answerConversationQuestion": {
          const result = await agent.answerConversationQuestion(command,id)
          send(ws,{v:PROTOCOL_VERSION,type:"ack",id,result})
          return
        }
        case "chat.respondTool": {
          await agent.respondTool(command)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          return
        }
        case "chat.getAsyncQuestionResponse": {
          const result = await agent.getAsyncQuestionResponse(command.chatId, command.questionKey)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          return
        }
        case "chat.answerAsyncQuestion": {
          const receivedAt = Date.now()
          if (process.env.STILLON_DEBUG_ASYNC_ANSWERS === "1") console.debug("[stillon/async-answer]", { stage: "server_received", commandId: id, submissionId: command.submissionId })
          const result = await agent.answerAsyncQuestion(command)
          if (process.env.STILLON_DEBUG_ASYNC_ANSWERS === "1") console.debug("[stillon/async-answer]", { stage: "server_ack", commandId: id, submissionId: result.submissionId, status: result.status, elapsedMs: Date.now() - receivedAt })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "message.enqueue": {
          if (command.steer === true && !ws.data.canManageSchedules) agent.restrictScheduleAccess(command.chatId)
          const result = await agent.enqueue(command, { schedules: ws.data.canManageSchedules === true })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "message.steer": {
          const result = await agent.steer(command)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "message.updateQueued": {
          await agent.updateQueued(command, ws.data.canManageSchedules === true)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "message.dequeue": {
          await agent.dequeue(command)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await broadcastChatAndSidebar(command.chatId)
          return
        }
        case "terminal.create": {
          const project = store.getProject(command.projectId)
          if (!project) {
            throw new Error("Workspace not found")
          }
          const snapshot = terminals.createTerminal({
            projectPath: project.localPath,
            terminalId: command.terminalId,
            cols: command.cols,
            rows: command.rows,
            scrollback: command.scrollback,
          })
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id, result: snapshot })
          return
        }
        case "terminal.input": {
          terminals.write(command.terminalId, command.data)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          return
        }
        case "terminal.resize": {
          terminals.resize(command.terminalId, command.cols, command.rows)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          return
        }
        case "terminal.close": {
          terminals.close(command.terminalId)
          send(ws, { v: PROTOCOL_VERSION, type: "ack", id })
          await pushTerminalSnapshot(command.terminalId)
          return
        }
        default:
          throw new Error("Unknown command")
      }

      await broadcastSnapshots()
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error)
      console.error("[ws-router] command failed", {
        id,
        type: command.type,
        message: messageText,
      })
      send(ws, { v: PROTOCOL_VERSION, type: "error", id, message: messageText })
    }
  }

  return {
    handleOpen(ws: ServerWebSocket<ClientState>) {
      if (ws.data.chunkTransport) {
        ws.data.transport = new SocketTransport({ enabled: true,
          write: frame => ws.send(frame) !== 0,
          fail: reason => ws.close(1013, reason),
        })
        ws.send(SOCKET_TRANSPORT_READY)
      }
      sockets.add(ws)
    },
    handleClose(ws: ServerWebSocket<ClientState>) {
      ws.data.transport?.dispose()
      sockets.delete(ws)
      ws.data.subscriptions.clear()
      ws.data.chatStreams?.clear()
      ws.data.snapshotSignatures?.clear()
    },
    broadcastSnapshots,
    broadcastLocalProjectsSnapshots: () => broadcastFilteredSnapshots({ includeLocalProjects: true }),
    broadcastChatStateImmediately,
    pushWorkspaceChange,
    scheduleBroadcast,
    scheduleChatStateBroadcast,
    pruneStaleEmptyChats: () => maybePruneStaleEmptyChats(),
    async handleMessage(ws: ServerWebSocket<ClientState>, raw: string | Buffer | ArrayBuffer | Uint8Array) {
      const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw)
      const complete = ws.data.transport ? ws.data.transport.receive(text) : text
      if (complete === null) return
      let parsed: unknown
      try {
        parsed = JSON.parse(complete)
      } catch {
        send(ws, { v: PROTOCOL_VERSION, type: "error", message: "Invalid JSON" })
        return
      }

      if (!isClientEnvelope(parsed)) {
        send(ws, { v: PROTOCOL_VERSION, type: "error", message: "Invalid envelope" })
        return
      }

      if (parsed.type === "subscribe") {
        if (parsed.topic?.type === "sidebar" && parsed.topic.view !== undefined) {
          const view = normalizeSidebarView(parsed.topic.view)
          if (!view) { send(ws, { v: PROTOCOL_VERSION, type: "error", id: parsed.id, message: "Invalid sidebar view" }); return }
          parsed.topic = { ...parsed.topic, view }
        }
        if (parsed.topic?.type === "project-schedules" && !ws.data.canManageSchedules) {
          sendEnvelope(ws, { v: PROTOCOL_VERSION, type: "error", id: parsed.id, message: "OWNER_ONLY" }); return
        }
        if (ws.data.workspaceId && (!parsed.topic || !workspaceTopicAllowed(parsed.topic, ws.data.workspaceId, store.state, terminals))) {
          send(ws, { v: PROTOCOL_VERSION, type: "error", id: parsed.id, message: "WORKSPACE_ONLY" }); return
        }
        if (!parsed.topic || !["sidebar", "local-projects", "keybindings", "app-settings", "codex-model-policy", "claude-model-policy", "project-schedules", "chat", "terminal"].includes(parsed.topic.type)) {
          send(ws, { v: PROTOCOL_VERSION, type: "error", id: parsed.id, message: "Unknown subscription topic" })
          return
        }
        const snapshotSignatures = ensureSnapshotSignatures(ws)
        ws.data.subscriptions.set(parsed.id, parsed.topic)
        snapshotSignatures.delete(parsed.id)
        ws.data.chatStreams?.delete(parsed.id)
        if (parsed.topic.type === "chat" && store.state.chatsById.has(parsed.topic.chatId)) {
          await store.openChatHistory(parsed.topic.chatId)
          if (ws.data.subscriptions.get(parsed.id) !== parsed.topic) return
        }
        if (parsed.topic.type === "local-projects" && !ws.data.workspaceId) {
          // Saved StillOn projects can be rendered immediately. Provider
          // history discovery continues in the background and pushes updates.
          const discovery = refreshDiscovery()
          await pushSnapshots(ws, { skipPrune: true })
          void discovery.then(() => {
            if (ws.data.subscriptions.has(parsed.id)) {
              void pushSnapshots(ws, { skipPrune: true })
            }
          })
          return
        }
        await pushSnapshots(ws, { skipPrune: true })
        return
      }

      if (parsed.type === "unsubscribe") {
        const snapshotSignatures = ensureSnapshotSignatures(ws)
        ws.data.subscriptions.delete(parsed.id)
        snapshotSignatures.delete(parsed.id)
        ws.data.chatStreams?.delete(parsed.id)
        send(ws, { v: PROTOCOL_VERSION, type: "ack", id: parsed.id })
        return
      }

      if (ws.data.sharedTaskOperationId && (ws.data.sharedTaskOperationId !== parsed.id || parsed.command.type !== "chat.send"
        || parsed.command.chatId || parsed.command.projectId !== ws.data.workspaceId)) {
        sendEnvelope(ws, { v: PROTOCOL_VERSION, type: "error", id: parsed.id, message: "WORKSPACE_ONLY" }); return
      }
      if (ws.data.workspaceId && !workspaceCommandAllowed(parsed.command, ws.data.workspaceId, store.state, terminals)) {
        sendEnvelope(ws, { v: PROTOCOL_VERSION, type: "error", id: parsed.id, message: "WORKSPACE_ONLY" }); return
      }
      // Read-only, per-result prediction. Keep unsent text out of durable
      // operation receipts, transcript snapshots and other subscribers.
      if (parsed.command?.type === "codex.predictPrompt") {
        const { chatId, resultId } = parsed.command
        const watching = () => ws.data.canManageSchedules === true && !ws.data.workspaceId && [...ws.data.subscriptions.values()]
          .some(topic => topic.type === "chat" && topic.chatId === chatId)
        const result = watching() && typeof resultId === "string" && resultId.length <= 64
          ? await agent.predictPrompt(chatId, resultId).catch(() => null) : null
        if (sockets.has(ws)) sendEnvelope(ws, { v: PROTOCOL_VERSION, type: "ack", id: parsed.id, result: watching() ? result : null })
        return
      }
      if (ws.data.remoteOwnerId && parsed.command.type !== "system.ping") {
        try {
          if (!remoteOperations) throw new Error("Remote command receipts are unavailable")
          const prior = remoteOperations.begin(ws.data.remoteOwnerId, parsed.id, parsed.command)
          if (prior) { sendEnvelope(ws, prior); return }
        } catch (error) { sendEnvelope(ws, { v: PROTOCOL_VERSION, type: "error", id: parsed.id, message: error instanceof Error ? error.message : "Operation unavailable" }); return }
      }
      if (!ws.data.canManageSchedules && "chatId" in parsed.command && typeof parsed.command.chatId === "string" && ["chat.send", "message.steer", "chat.respondTool", "chat.answerAsyncQuestion","chat.answerConversationQuestion"].includes(parsed.command.type)) agent.restrictScheduleAccess(parsed.command.chatId)
      await handleCommand(ws, parsed)
    },
    dispose() {
      if (pendingBroadcastTimer) {
        clearTimeout(pendingBroadcastTimer)
      }
      agent.setBackgroundErrorReporter?.(null)
      disposeTerminalEvents()
      disposeKeybindingEvents()
      disposeAppSettingsEvents()
      disposeModelPolicyEvents?.()
      disposeClaudeModelPolicyEvents?.()
    },
  }
}
