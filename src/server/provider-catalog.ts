import type { ClaudeModelPolicy } from "../shared/claude-model-policy"
import type {
  AgentProvider,
  ClaudeModelOptions,
  CodexModelOptions,
  ClaudeContextWindow,
  ModelOptions,
  ProviderCatalogEntry,
  ProviderModelOption,
  ServiceTier,
} from "../shared/types"
import {
  DEFAULT_CLAUDE_MODEL_OPTIONS,
  PROVIDERS,
  normalizeClaudeContextWindow,
  normalizeCodexOptions,
  applyCodexModelPolicy,
  applyClaudeModelPolicy,
  normalizeProviderModelId,
  isClaudeReasoningEffort,
} from "../shared/types"

import type { CodexModelPolicy } from "../shared/codex-model-policy"

export interface ClaudeSdkModelInfo {
  resolvedModel?: string
  value: string
  displayName?: string
  description?: string
  supportsFastMode?: boolean
  supportsEffort?: boolean
  supportedEffortLevels?: readonly string[]
  supportsAdaptiveThinking?: boolean
}

function createServerProviders(): ProviderCatalogEntry[] {
  return PROVIDERS.filter(provider => provider.id === "codex" || provider.id === "claude").map((provider) => ({ ...provider }))
}

export const SERVER_PROVIDERS: ProviderCatalogEntry[] = createServerProviders()

export function applyServerClaudeModelPolicy(policy: ClaudeModelPolicy) {
  applyClaudeModelPolicy(policy)
  const index = SERVER_PROVIDERS.findIndex((provider) => provider.id === "claude")
  SERVER_PROVIDERS.splice(index, 1, { ...PROVIDERS.find((provider) => provider.id === "claude")! })
}

export function applyServerCodexModelPolicy(policy: CodexModelPolicy) {
  applyCodexModelPolicy(policy)
  const index = SERVER_PROVIDERS.findIndex((provider) => provider.id === "codex")
  SERVER_PROVIDERS.splice(index, 1, { ...PROVIDERS.find((provider) => provider.id === "codex")! })
}

export function resetServerProvidersForTests() {
  SERVER_PROVIDERS.splice(0, SERVER_PROVIDERS.length, ...createServerProviders())
}

function modelFamily(value: string) {
  const match = value.match(/^(?:claude-)?([a-z]+)(?:-|$)/i)
  return match?.[1]?.toLowerCase() ?? value.toLowerCase()
}

function sdkModelMatchScore(model: ClaudeSdkModelInfo, option: ProviderModelOption) {
  const modelValue = (model.resolvedModel || model.value).toLowerCase()
  if (modelValue === option.id.toLowerCase()) return 3
  if (option.aliases?.some((alias) => alias.toLowerCase() === modelValue)) return 2
  const optionKeys = [option.id, ...(option.aliases ?? [])].map(modelFamily)
  return optionKeys.includes(modelFamily(model.value)) ? 1 : 0
}

function findSdkModelForOption(models: readonly ClaudeSdkModelInfo[], option: ProviderModelOption) {
  let bestModel: ClaudeSdkModelInfo | undefined
  let bestScore = 0
  for (const model of models) {
    const score = sdkModelMatchScore(model, option)
    if (score > bestScore) {
      bestModel = model
      bestScore = score
    }
  }
  return bestModel
}

export function applyClaudeSdkModels(models: readonly ClaudeSdkModelInfo[]) {
  const claudeIndex = SERVER_PROVIDERS.findIndex((provider) => provider.id === "claude")
  const claudeProvider = SERVER_PROVIDERS[claudeIndex]
  if (!claudeProvider) return false

  const nextModels = claudeProvider.models.map((option) => {
    const sdkModel = findSdkModelForOption(models, option)
    if (!sdkModel) return option
    return {
      ...option,
      ...(sdkModelMatchScore(sdkModel, option) >= 2 ? { supportsFastMode: sdkModel.supportsFastMode === true } : {}),
      label: sdkModel.displayName?.trim() || option.label,
      supportsEffort: sdkModel.supportsEffort ?? option.supportsEffort,
    }
  })

  if (JSON.stringify(nextModels) === JSON.stringify(claudeProvider.models)) {
    return false
  }

  SERVER_PROVIDERS.splice(claudeIndex, 1, {
    ...claudeProvider,
    models: nextModels,
  })
  return true
}

export function getServerProviderCatalog(provider: AgentProvider): ProviderCatalogEntry {
  const entry = SERVER_PROVIDERS.find((candidate) => candidate.id === provider)
  if (!entry) {
    throw new Error(`Unknown provider: ${provider}`)
  }
  return entry
}

export function normalizeServerModel(provider: AgentProvider, model?: string): string {
  const catalog = getServerProviderCatalog(provider)
  const normalizedModel = normalizeProviderModelId(provider, model, catalog.defaultModel)
  if (catalog.models.some((candidate) => candidate.id === normalizedModel)) {
    return normalizedModel
  }
  return catalog.defaultModel
}

export function normalizeClaudeModelOptions(
  model: string,
  modelOptions?: ModelOptions,
  legacyEffort?: string
): ClaudeModelOptions {
  const reasoningEffort = modelOptions?.claude?.reasoningEffort
  return {
    reasoningEffort: isClaudeReasoningEffort(reasoningEffort)
      ? reasoningEffort
      : isClaudeReasoningEffort(legacyEffort)
        ? legacyEffort
        : DEFAULT_CLAUDE_MODEL_OPTIONS.reasoningEffort,
    ...(typeof modelOptions?.claude?.fastMode === "boolean" &&
      getServerProviderCatalog("claude").models.some(option => option.id === model && option.supportsFastMode)
      ? { fastMode: modelOptions.claude.fastMode } : {}),
    contextWindow: normalizeClaudeContextWindow(model, modelOptions?.claude?.contextWindow as ClaudeContextWindow | undefined),
  }
}

export function normalizeCodexModelOptions(
  model: string,
  modelOptions?: ModelOptions,
  legacyEffort?: string
): CodexModelOptions {
  return normalizeCodexOptions(model, modelOptions?.codex, legacyEffort)
}

export function codexServiceTierFromModelOptions(modelOptions: CodexModelOptions): ServiceTier | undefined {
  return modelOptions.fastMode ? "fast" : undefined
}
