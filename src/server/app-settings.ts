import { profileHome } from "./windows-storage"
import { applyWorkspaceCollapsePatch, normalizeWorkspaceCollapsed, normalizeWorkspaceCollapseVersions } from "../shared/workspace-collapse"
import { mergeQuickCommands } from "../shared/quick-commands"
import { migrateQuickCommandDefaults } from "./quick-command-migrations"
import { mergeAppearance, normalizeAppearance } from "../shared/appearance"
import { watch, type FSWatcher } from "node:fs"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { getSettingsFilePath, LOG_PREFIX } from "../shared/branding"
import { normalizeMachineName } from "./machine-name"
import { applyAgentNetworkPatch, normalizeAgentNetworkSettings } from "./agent-network"
import {
  normalizeDeepSeekPreference, geminiDefaults, agyDefaults,
  type DeepSeekModelOptions,
  DEFAULT_CLAUDE_MODEL_OPTIONS,
  DEFAULT_CLAUDE_PERMISSION_MODE,
  DEFAULT_CODEX_MODEL_OPTIONS,
  DEFAULT_CODEX_PERMISSION_MODE,
  getCodexModelForRole,
  isClaudeReasoningEffort,
  normalizeClaudePermissionMode,
  normalizeCodexPreference,
  normalizeClaudeContextWindow,
  normalizeClaudeModelId,
  supportsClaudeMaxReasoningEffort,
  type AppSettingsPatch,
  type AppSettingsSnapshot,
  type AppThemePreference,
  type ChatProviderPreferences,
  type ChatSoundId,
  type ChatSoundPreference,
  type ClaudeModelOptions,
  type ClaudePermissionMode,
  type CodexModelOptions,
  type CodexTransport,
  type DefaultProviderPreference,
  type EditorPreset,
  type ProviderPreference,
} from "../shared/types"

interface AppSettingsFile {
  statisticsEpoch?: unknown
  showSessionStatistics?: unknown
  workspaceCollapseVersions?: unknown
  workspaceCollapsed?: unknown
  quickCommands?: unknown
  appearance?: unknown
  browserSettingsMigrated?: unknown
  machineName?: unknown
  theme?: unknown
  codexPromptPredictions?: unknown
  codexFollowUp?: unknown
  chatSendShortcut?: unknown
  chatSoundPreference?: unknown
  chatSoundId?: unknown
  terminal?: {
    scrollbackLines?: unknown
    minColumnWidth?: unknown
  }
  editor?: {
    preset?: unknown
    commandTemplate?: unknown
  }
  defaultProvider?: unknown
  codexTransport?: unknown
  codexApiTransport?: unknown
  defaultProjectId?: unknown
  providerDefaults?: {
    claude?: Partial<ProviderPreference<Partial<ClaudeModelOptions>>> & { effort?: unknown }
    codex?: Partial<ProviderPreference<Partial<CodexModelOptions>>> & { effort?: unknown }
    gemini?: { model?: string }
    agy?: { model?: string; modelOptions?: { reasoningEffort?: string } }
    deepseek?: Partial<ProviderPreference<Partial<DeepSeekModelOptions>>> & { effort?: unknown }
  }
  network?: unknown
}

type AppSettingsState = AppSettingsSnapshot & { statisticsEpoch: string | null }

interface NormalizedAppSettings {
  payload: AppSettingsState
  shouldWrite: boolean
}

export interface AppSettingsManagerOptions {
  /** The system-provided label used until the user saves a custom local name. */
  defaultMachineName?: string
}

const DEFAULT_TERMINAL_SCROLLBACK = 1_000
const MIN_TERMINAL_SCROLLBACK = 500
const MAX_TERMINAL_SCROLLBACK = 5_000
const DEFAULT_TERMINAL_MIN_COLUMN_WIDTH = 450
const MIN_TERMINAL_MIN_COLUMN_WIDTH = 250
const MAX_TERMINAL_MIN_COLUMN_WIDTH = 900
const DEFAULT_EDITOR_PRESET: EditorPreset = "system"
const DEFAULT_CHAT_SOUND_PREFERENCE: ChatSoundPreference = "always"
const DEFAULT_CHAT_SOUND_ID: ChatSoundId = "funk"

function formatDisplayPath(filePath: string) {
  const homePath = homedir()
  if (filePath === homePath) return "~"
  if (filePath.startsWith(`${homePath}${path.sep}`)) {
    return `~${filePath.slice(homePath.length)}`
  }
  return filePath
}


function createDefaultProviderDefaults(): ChatProviderPreferences {
  return {
    claude: {
      model: normalizeClaudeModelId(),
      modelOptions: { ...DEFAULT_CLAUDE_MODEL_OPTIONS },
      permissionMode: DEFAULT_CLAUDE_PERMISSION_MODE,
    },
    codex: {
      model: getCodexModelForRole("conversation"),
      modelOptions: { ...DEFAULT_CODEX_MODEL_OPTIONS },
      permissionMode: DEFAULT_CODEX_PERMISSION_MODE,
    },
  }
}

function clampNumber(value: unknown, fallback: number, min: number, max: number) {
  const numberValue = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(numberValue)) return fallback
  return Math.min(max, Math.max(min, Math.round(numberValue)))
}

function normalizeTheme(value: unknown): AppThemePreference {
  return value === "light" || value === "dark" || value === "system" ? value : "system"
}

function normalizeChatSoundPreference(value: unknown): ChatSoundPreference {
  return value === "never" || value === "unfocused" || value === "always" ? value : DEFAULT_CHAT_SOUND_PREFERENCE
}

function normalizeChatSoundId(value: unknown): ChatSoundId {
  switch (value) {
    case "blow":
    case "bottle":
    case "frog":
    case "funk":
    case "glass":
    case "ping":
    case "pop":
    case "purr":
    case "tink":
      return value
    default:
      return DEFAULT_CHAT_SOUND_ID
  }
}

function normalizeDefaultProvider(value: unknown): DefaultProviderPreference {
  return (value === "gemini" || value === "agy") || value === "deepseek" || value === "claude" || value === "codex" || value === "last_used" ? value : "last_used"
}

function normalizeDefaultProjectId(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed || null
}

function normalizeCodexTransport(value: unknown): CodexTransport {
  return value === "exec" ? "exec" : "app-server"
}

function normalizeEditorPreset(_value: unknown): EditorPreset {
  return DEFAULT_EDITOR_PRESET
}

function normalizeEditorCommandTemplate(_value: unknown, _preset: EditorPreset) {
  return ""
}

function normalizeClaudePreference(value?: {
  model?: unknown
  effort?: unknown
  modelOptions?: Partial<Record<keyof ClaudeModelOptions, unknown>>
  permissionMode?: unknown
}): ProviderPreference<ClaudeModelOptions, ClaudePermissionMode> {
  const model = normalizeClaudeModelId(typeof value?.model === "string" ? value.model : undefined)
  const reasoningEffort = value?.modelOptions?.reasoningEffort
  const normalizedEffort = isClaudeReasoningEffort(reasoningEffort)
    ? reasoningEffort
    : isClaudeReasoningEffort(value?.effort)
      ? value.effort
      : DEFAULT_CLAUDE_MODEL_OPTIONS.reasoningEffort

  return {
    model,
    modelOptions: {
      ...(typeof value?.modelOptions?.fastMode === "boolean" ? { fastMode: value.modelOptions.fastMode } : {}),
      reasoningEffort: !supportsClaudeMaxReasoningEffort(model) && normalizedEffort === "max" ? "high" : normalizedEffort,
      contextWindow: normalizeClaudeContextWindow(model, value?.modelOptions?.contextWindow),
    },
    permissionMode: normalizeClaudePermissionMode(value?.permissionMode),
  }
}

function normalizeProviderDefaults(value: AppSettingsFile["providerDefaults"] | undefined): ChatProviderPreferences {
  const defaults = createDefaultProviderDefaults()
  return {
    claude: normalizeClaudePreference(value?.claude ?? defaults.claude),
    codex: normalizeCodexPreference(value?.codex ?? defaults.codex),
    ...geminiDefaults(value?.gemini),
    ...agyDefaults(value?.agy),
    deepseek: normalizeDeepSeekPreference(value?.deepseek),
  }
}

function toFilePayload(state: AppSettingsState) {
  return {
    statisticsEpoch: state.statisticsEpoch,
    showSessionStatistics: state.showSessionStatistics === true,
    browserSettingsMigrated: state.browserSettingsMigrated,
    machineName: state.machineName,
    theme: state.theme,
    appearance: state.appearance,
    quickCommands: state.quickCommands,
    workspaceCollapsed: { ...state.workspaceCollapsed },
    workspaceCollapseVersions: { ...state.workspaceCollapseVersions },
    codexPromptPredictions: state.codexPromptPredictions === true,
    codexFollowUp: state.codexFollowUp ?? "steer",
    chatSendShortcut: state.chatSendShortcut ?? "enter",
    chatSoundPreference: state.chatSoundPreference,
    chatSoundId: state.chatSoundId,
    terminal: state.terminal,
    editor: state.editor,
    defaultProvider: state.defaultProvider,
    codexTransport: state.codexTransport,
    codexApiTransport: state.codexApiTransport ?? "auto",
    defaultProjectId: state.defaultProjectId,
    providerDefaults: {
      ...state.providerDefaults,
      claude: normalizeClaudePreference(state.providerDefaults.claude),
      codex: normalizeCodexPreference(state.providerDefaults.codex),
      ...geminiDefaults(state.providerDefaults.gemini),
      ...agyDefaults(state.providerDefaults.agy),
      deepseek: normalizeDeepSeekPreference(state.providerDefaults.deepseek),
    },
    network: state.network,
  }
}

function toSnapshot(state: AppSettingsState): AppSettingsSnapshot {
  return {
    showSessionStatistics: state.showSessionStatistics === true,
    browserSettingsMigrated: state.browserSettingsMigrated,
    machineName: state.machineName,
    theme: state.theme,
    appearance: state.appearance,
    quickCommands: state.quickCommands,
    workspaceCollapsed: { ...state.workspaceCollapsed },
    workspaceCollapseVersions: { ...state.workspaceCollapseVersions },
    codexPromptPredictions: state.codexPromptPredictions === true,
    codexFollowUp: state.codexFollowUp ?? "steer",
    chatSendShortcut: state.chatSendShortcut ?? "enter",
    chatSoundPreference: state.chatSoundPreference,
    chatSoundId: state.chatSoundId,
    terminal: state.terminal,
    editor: state.editor,
    defaultProvider: state.defaultProvider,
    codexTransport: state.codexTransport,
    codexApiTransport: state.codexApiTransport ?? "auto",
    defaultProjectId: state.defaultProjectId,
    providerDefaults: {
      ...state.providerDefaults,
      claude: normalizeClaudePreference(state.providerDefaults.claude),
      codex: normalizeCodexPreference(state.providerDefaults.codex),
      ...geminiDefaults(state.providerDefaults.gemini),
      ...agyDefaults(state.providerDefaults.agy),
      deepseek: normalizeDeepSeekPreference(state.providerDefaults.deepseek),
    },
    network: state.network,
    warning: state.warning,
    filePathDisplay: state.filePathDisplay,
  }
}

function normalizeAppSettings(
  value: unknown,
  filePath = getSettingsFilePath(profileHome()),
  defaultMachineName = "This Machine",
): NormalizedAppSettings {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as AppSettingsFile
    : null
  const warnings: string[] = []

  const hasLegacyAnalyticsSettings = Boolean(
    source && ("analyticsEnabled" in source || "analyticsUserId" in source)
  )

  const editorPreset = normalizeEditorPreset(source?.editor?.preset)
  const machineName = normalizeMachineName(source?.machineName)
    ?? normalizeMachineName(defaultMachineName)
    ?? "This Machine"
  const storedAppearance = source?.appearance as { schemaVersion?: unknown } | undefined
  if (storedAppearance?.schemaVersion !== undefined && storedAppearance.schemaVersion !== 1) {
    warnings.push("Appearance version is unsupported; personal skin files were kept")
  }
  const normalizedNetwork = normalizeAgentNetworkSettings(source?.network)
  warnings.push(...normalizedNetwork.warnings)
  const state: AppSettingsState = {
    statisticsEpoch: source?.showSessionStatistics === true
      ? (typeof source.statisticsEpoch === "string" && source.statisticsEpoch ? source.statisticsEpoch : crypto.randomUUID())
      : null,
    browserSettingsMigrated: source?.browserSettingsMigrated === true,
    machineName,
    showSessionStatistics: source?.showSessionStatistics === true,
    theme: normalizeTheme(source?.theme),
    appearance: normalizeAppearance(source?.appearance),
    quickCommands: migrateQuickCommandDefaults(source?.quickCommands),
    workspaceCollapsed: normalizeWorkspaceCollapsed(source?.workspaceCollapsed),
    workspaceCollapseVersions: normalizeWorkspaceCollapseVersions(source?.workspaceCollapseVersions, normalizeWorkspaceCollapsed(source?.workspaceCollapsed)),
    codexPromptPredictions: source?.codexPromptPredictions === true,
    codexFollowUp: source?.codexFollowUp === "queue" ? "queue" : "steer",
    chatSendShortcut: source?.chatSendShortcut === "ctrl-enter" ? "ctrl-enter" : "enter",
    chatSoundPreference: normalizeChatSoundPreference(source?.chatSoundPreference),
    chatSoundId: normalizeChatSoundId(source?.chatSoundId),
    terminal: {
      scrollbackLines: clampNumber(source?.terminal?.scrollbackLines, DEFAULT_TERMINAL_SCROLLBACK, MIN_TERMINAL_SCROLLBACK, MAX_TERMINAL_SCROLLBACK),
      minColumnWidth: clampNumber(source?.terminal?.minColumnWidth, DEFAULT_TERMINAL_MIN_COLUMN_WIDTH, MIN_TERMINAL_MIN_COLUMN_WIDTH, MAX_TERMINAL_MIN_COLUMN_WIDTH),
    },
    editor: {
      preset: editorPreset,
      commandTemplate: normalizeEditorCommandTemplate(source?.editor?.commandTemplate, editorPreset),
    },
    defaultProvider: normalizeDefaultProvider(source?.defaultProvider),
    codexTransport: normalizeCodexTransport(source?.codexTransport),
    codexApiTransport: source?.codexApiTransport === "https" ? "https" : "auto",
    defaultProjectId: normalizeDefaultProjectId(source?.defaultProjectId),
    providerDefaults: normalizeProviderDefaults(source?.providerDefaults),
    network: normalizedNetwork.settings,
    warning: null,
    filePathDisplay: formatDisplayPath(filePath),
  }

  const shouldWrite = hasLegacyAnalyticsSettings
    || JSON.stringify(source ? toComparablePayload(source) : null) !== JSON.stringify(toFilePayload(state))
  state.warning = warnings.length > 0
    ? `Some settings were reset to defaults: ${warnings.join("; ")}`
    : null

  return {
    payload: state,
    shouldWrite,
  }
}

function toComparablePayload(source: AppSettingsFile) {
  return {
    statisticsEpoch: source.statisticsEpoch ?? null,
    browserSettingsMigrated: source.browserSettingsMigrated,
    machineName: source.machineName,
    showSessionStatistics: source.showSessionStatistics === true,
    theme: source.theme,
    appearance: source.appearance,
    quickCommands: source.quickCommands,
    workspaceCollapsed: source.workspaceCollapsed,
    workspaceCollapseVersions: source.workspaceCollapseVersions,
    codexPromptPredictions: source.codexPromptPredictions === true,
    codexFollowUp: source.codexFollowUp,
    chatSendShortcut: source.chatSendShortcut,
    chatSoundPreference: source.chatSoundPreference,
    chatSoundId: source.chatSoundId,
    terminal: source.terminal,
    editor: source.editor,
    defaultProvider: source.defaultProvider,
    codexTransport: source.codexTransport,
    codexApiTransport: source.codexApiTransport,
    defaultProjectId: source.defaultProjectId,
    providerDefaults: source.providerDefaults,
    network: source.network,
  }
}

function applyPatch(
  state: AppSettingsState,
  patch: AppSettingsPatch,
  defaultMachineName: string,
): AppSettingsState {
  if ("codexApiTransport" in patch && patch.codexApiTransport !== "auto" && patch.codexApiTransport !== "https") {
    throw new Error("Codex connection must be Automatic or HTTPS only.")
  }
  const workspaceView = applyWorkspaceCollapsePatch(state.workspaceCollapsed, state.workspaceCollapseVersions,
    patch.workspaceCollapsed, patch.workspaceCollapseExpectedVersions)
  const network = patch.network
    ? applyAgentNetworkPatch(state.network, patch.network)
    : state.network
  return normalizeAppSettings({
    ...toFilePayload(state),
    ...patch,
    appearance: mergeAppearance(state.appearance, patch.appearance),
    quickCommands: mergeQuickCommands(state.quickCommands, patch.quickCommands),
    ...workspaceView,
    defaultProjectId: "defaultProjectId" in patch ? patch.defaultProjectId : state.defaultProjectId,
    terminal: {
      ...state.terminal,
      ...patch.terminal,
    },
    editor: {
      ...state.editor,
      ...patch.editor,
    },
    providerDefaults: {
      ...geminiDefaults(patch.providerDefaults?.gemini?.model ? patch.providerDefaults.gemini : state.providerDefaults.gemini),
      ...agyDefaults(state.providerDefaults.agy, patch.providerDefaults?.agy),
      deepseek: normalizeDeepSeekPreference({ ...state.providerDefaults.deepseek, ...patch.providerDefaults?.deepseek,
        modelOptions: { ...state.providerDefaults.deepseek?.modelOptions, ...patch.providerDefaults?.deepseek?.modelOptions } }),
      claude: {
        ...state.providerDefaults.claude,
        ...patch.providerDefaults?.claude,
        modelOptions: {
          ...state.providerDefaults.claude.modelOptions,
          ...(patch.providerDefaults?.claude?.model && patch.providerDefaults.claude.model !== state.providerDefaults.claude.model
            ? { fastMode: undefined } : {}),
          ...patch.providerDefaults?.claude?.modelOptions,
        },
      },
      codex: {
        ...state.providerDefaults.codex,
        ...patch.providerDefaults?.codex,
        modelOptions: {
          ...state.providerDefaults.codex.modelOptions,
          ...patch.providerDefaults?.codex?.modelOptions,
        },
      },
    },
    network,
  }, state.filePathDisplay, defaultMachineName).payload
}

async function readSettingsBytes(filePath: string) {
  try {
    return await readFile(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

async function readSettingsFile(filePath: string, defaultMachineName?: string) {
  const bytes = await readSettingsBytes(filePath)
  let value: unknown
  let reason: string | undefined
  if (bytes !== null) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      if (!text.trim()) reason = "is empty"
      else {
        value = JSON.parse(text)
        if (!value || typeof value !== "object" || Array.isArray(value)) reason = "must contain a JSON object"
      }
    } catch {
      reason = "contains invalid JSON or UTF-8"
    }
  }
  const normalized = normalizeAppSettings(reason ? undefined : value, filePath, defaultMachineName)
  // An unreadable document must never be treated as a missing, first-run file.
  const writeError = reason
    ? `The settings file ${reason}. StillOn left it untouched and is using temporary defaults. To save changes, repair or rename settings.json on the computer running StillOn.`
    : null
  if (writeError) normalized.payload.warning = writeError
  return { ...normalized, bytes, writeError }
}

export async function readAppSettingsSnapshot(filePath = getSettingsFilePath(profileHome())) {
  return toSnapshot((await readSettingsFile(filePath)).payload)
}

export class AppSettingsManager {
  readonly filePath: string
  private readonly defaultMachineName: string
  private watcher: FSWatcher | null = null
  private state: AppSettingsState
  private readonly listeners = new Set<(snapshot: AppSettingsSnapshot) => void>()
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(filePath = getSettingsFilePath(profileHome()), options: AppSettingsManagerOptions = {}) {
    this.filePath = filePath
    this.defaultMachineName = normalizeMachineName(options.defaultMachineName) ?? "This Machine"
    this.state = normalizeAppSettings(undefined, filePath, this.defaultMachineName).payload
  }

  async initialize() {
    await mkdir(path.dirname(this.filePath), { recursive: true })
    await this.reload({ persistNormalized: true })
    this.startWatching()
  }

  dispose() {
    this.watcher?.close()
    this.watcher = null
    this.listeners.clear()
  }

  /** A fresh enablement never enrolls sessions from an earlier debug window. */
  getStatisticsEpoch() {
    return this.state.showSessionStatistics === true ? this.state.statisticsEpoch : null
  }

  getSnapshot() {
    return toSnapshot(this.state)
  }

  onChange(listener: (snapshot: AppSettingsSnapshot) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  reload(options?: { persistNormalized?: boolean }): Promise<void> {
    const result = this.writeQueue.then(async () => {
      const current = await this.readState()
      if (!current.writeError && (current.externalViewChanged || (options?.persistNormalized && current.shouldWrite))) {
        await this.save(current.payload, current.bytes)
      }
      this.setState(current.payload)
    })
    this.writeQueue = result.catch(() => {})
    return result
  }

  writePatch(patch: AppSettingsPatch): Promise<AppSettingsSnapshot> {
    const result = this.writeQueue.then(() => this.persistPatch(patch))
    this.writeQueue = result.catch(() => {})
    return result
  }

  private async persistPatch(patch: AppSettingsPatch) {
    if (patch.showSessionStatistics !== undefined && typeof patch.showSessionStatistics !== "boolean") throw new Error("Session statistics must be a boolean.")
    if ("codexPromptPredictions" in patch && typeof patch.codexPromptPredictions !== "boolean") throw new Error("Composer predictions must be a boolean.")
    if (patch.codexFollowUp !== undefined && !["steer", "queue"].includes(patch.codexFollowUp)) throw new Error("Invalid Codex follow-up preference.")
    if (patch.chatSendShortcut !== undefined && patch.chatSendShortcut !== "enter" && patch.chatSendShortcut !== "ctrl-enter") throw new Error("Invalid chat send shortcut.")
    // A watcher notification can be delayed or missed. Merge against the file on
    // disk so an automatic patch cannot overwrite damage or a recent repair.
    const current = await this.readState()
    if (current.writeError) {
      this.setState(current.payload)
      throw new Error(current.writeError)
    }
    const nextState = {
      ...applyPatch(current.payload, patch, this.defaultMachineName),
      warning: null,
      filePathDisplay: formatDisplayPath(this.filePath),
    }
    await mkdir(path.dirname(this.filePath), { recursive: true })
    await this.save(nextState, current.bytes)
    this.setState(nextState)
    return toSnapshot(nextState)
  }

  private async save(state: AppSettingsState, original: Buffer | null) {
    const content = `${JSON.stringify(toFilePayload(state), null, 2)}\n`
    if (original === null) {
      await writeFile(this.filePath, content, { flag: "wx", mode: 0o600 })
      return
    }
    const temporary = `${this.filePath}.${crypto.randomUUID()}.tmp`
    try {
      await writeFile(temporary, content, { flag: "wx", mode: 0o600 })
      if (!(await readSettingsBytes(this.filePath))?.equals(original)) {
        throw new Error("Settings changed on disk. Reload settings and try again.")
      }
      await rename(temporary, this.filePath)
    } finally { await rm(temporary, { force: true }) }
  }

  private async readState() {
    const current = await readSettingsFile(this.filePath, this.defaultMachineName)
    const { payload } = current
    let externalViewChanged = false
    for (const [id, collapsed] of Object.entries(payload.workspaceCollapsed ?? {})) {
      if (Object.hasOwn(this.state.workspaceCollapsed ?? {}, id)
        && this.state.workspaceCollapsed?.[id] !== collapsed
        && (payload.workspaceCollapseVersions?.[id] ?? 0) <= (this.state.workspaceCollapseVersions?.[id] ?? 0)) {
        payload.workspaceCollapseVersions![id] = (this.state.workspaceCollapseVersions?.[id] ?? 0) + 1
        externalViewChanged = true
      }
    }
    return { ...current, externalViewChanged }
  }

  private setState(state: AppSettingsState) {
    this.state = state
    const snapshot = toSnapshot(state)
    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }

  private startWatching() {
    this.watcher?.close()
    try {
      this.watcher = watch(path.dirname(this.filePath), { persistent: false }, (_eventType, filename) => {
        if (filename && filename !== path.basename(this.filePath)) {
          return
        }
        void this.reload().catch((error: unknown) => {
          console.warn(`${LOG_PREFIX} Failed to reload settings:`, error)
        })
      })
    } catch (error) {
      console.warn(`${LOG_PREFIX} Failed to watch settings file:`, error)
      this.watcher = null
    }
  }
}
