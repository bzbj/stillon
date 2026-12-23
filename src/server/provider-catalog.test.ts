import { afterEach, describe, expect, test } from "bun:test"
import {
  SERVER_PROVIDERS,
  applyClaudeSdkModels,
  codexServiceTierFromModelOptions,
  normalizeClaudeModelOptions,
  normalizeCodexModelOptions,
  normalizeServerModel,
  resetServerProvidersForTests,
} from "./provider-catalog"
import { getCodexModelForRole, resolveClaudeApiModelId } from "../shared/types"

describe("provider catalog normalization", () => {
  afterEach(() => {
    resetServerProvidersForTests()
  })

  test("maps legacy Claude effort into shared model options", () => {
    expect(normalizeClaudeModelOptions("claude-opus-4-8", undefined, "max")).toEqual({
      reasoningEffort: "max",
      contextWindow: "200k",
    })
  })

  test("normalizes Claude context window only for supported models", () => {
    expect(normalizeClaudeModelOptions("claude-sonnet-4-6", {
      claude: {
        reasoningEffort: "medium",
        contextWindow: "1m",
      },
    })).toEqual({
      reasoningEffort: "medium",
      contextWindow: "1m",
    })

    expect(normalizeClaudeModelOptions("claude-haiku-4-5-20251001", {
      claude: {
        reasoningEffort: "medium",
        contextWindow: "1m",
      },
    })).toMatchObject({
      reasoningEffort: "medium",
    })
  })

  test("normalizes Codex model options and fast mode defaults", () => {
    expect(normalizeCodexModelOptions("gpt-6.2-sol", undefined)).toEqual({
      reasoningEffort: "xhigh",
      fastMode: true,
    })

    const normalized = normalizeCodexModelOptions("gpt-6.2-sol", {
      codex: {
        reasoningEffort: "ultra",
        fastMode: true,
      },
    })

    expect(normalized).toEqual({
      reasoningEffort: "ultra",
      fastMode: true,
    })
    expect(codexServiceTierFromModelOptions(normalized)).toBe("fast")

    expect(normalizeCodexModelOptions("gpt-6-luna", {
      codex: { reasoningEffort: "max", fastMode: true },
    })).toEqual({ reasoningEffort: "max", fastMode: true })

    expect(normalizeCodexModelOptions("gpt-5.4-mini", {
      codex: { reasoningEffort: "high", fastMode: true },
    })).toEqual({ reasoningEffort: "high", fastMode: true })
  })

  test("keeps Astra model, reasoning effort, and service tier through server normalization", () => {
    expect(normalizeServerModel("codex", "gpt-6.3-astra")).toBe("gpt-6.3-astra")
    for (const reasoningEffort of ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const) {
      for (const fastMode of [true, false]) {
        const normalized = normalizeCodexModelOptions("gpt-6.3-astra", {
          codex: { reasoningEffort, fastMode },
        })
        expect(normalized).toEqual({ reasoningEffort, fastMode })
        expect(codexServiceTierFromModelOptions(normalized)).toBe(fastMode ? "fast" : undefined)
      }
    }
  })

  test("normalizes server model ids through the shared alias catalog", () => {
    expect(normalizeServerModel("codex")).toBe(getCodexModelForRole("conversation"))
    expect(normalizeServerModel("claude", "fable")).toBe("claude-fable-5")
    expect(normalizeServerModel("claude", "opus")).toBe("claude-opus-4-8")
    expect(normalizeServerModel("codex", "gpt-5-codex")).toBe("gpt-6.2-sol")
    expect(normalizeServerModel("codex", "gpt-6-sol")).toBe("gpt-6.2-sol")
  })

  test("resolves Claude API model ids for 1m context window", () => {
    expect(resolveClaudeApiModelId("claude-fable-5", "1m")).toBe("claude-fable-5[1m]")
    expect(resolveClaudeApiModelId("claude-opus-4-8", "1m")).toBe("claude-opus-4-8[1m]")
    expect(resolveClaudeApiModelId("claude-fable-5", "200k")).toBe("claude-fable-5")
    expect(resolveClaudeApiModelId("claude-sonnet-4-6", "200k")).toBe("claude-sonnet-4-6")
  })

  test("overlays Claude model labels from the Agent SDK model catalog", () => {
    expect(applyClaudeSdkModels([
      { value: "claude-fable-5[1m]", displayName: "Fable from SDK", supportsEffort: true },
      { value: "claude-opus-4-7", displayName: "Opus 4.7", supportsEffort: true },
      { value: "claude-opus-4-8", displayName: "Opus from SDK", supportsEffort: true },
    ])).toBe(true)

    const claude = SERVER_PROVIDERS.find((provider) => provider.id === "claude")
    expect(claude?.models.find((model) => model.id === "claude-fable-5")?.label).toBe("Fable from SDK")
    expect(claude?.models.find((model) => model.id === "claude-opus-4-8")?.label).toBe("Opus from SDK")
  })
})

test("Claude Fast follows exact resolved model capabilities and never a family match", () => {
  const model = "claude-opus-4-8"
  const normalize = (fastMode: boolean) => normalizeClaudeModelOptions(model, { claude: { fastMode } }).fastMode
  try {
    applyClaudeSdkModels([{ value: "opus", resolvedModel: "claude-opus-4-9", supportsFastMode: true }])
    expect(normalize(true)).toBeUndefined()
    applyClaudeSdkModels([{ value: "opus", resolvedModel: model, supportsFastMode: true }])
    expect(normalize(true)).toBe(true)
    expect(normalize(false)).toBe(false)
    expect(normalizeClaudeModelOptions(model).fastMode).toBeUndefined()
    applyClaudeSdkModels([{ value: model, supportsFastMode: false }])
    expect(normalize(true)).toBeUndefined()
  } finally { resetServerProvidersForTests() }
})
