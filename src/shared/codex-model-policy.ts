import { z } from "zod"
import policy from "./codex-model-policy.json"

export const CODEX_REASONING_OPTIONS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "XHigh" },
  { id: "max", label: "Max" },
  { id: "ultra", label: "Ultra" },
  { id: "persistent", label: "Persistent" },
] as const

// The CLI owns the list per model. Keep IDs safe for both JSON-RPC and exec's quoted TOML override.
export const codexEffortSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u)

export function codexEffortLabel(id: string) {
  return CODEX_REASONING_OPTIONS.find(option => option.id === id)?.label
    ?? id.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, letter => letter.toUpperCase())
}

const modelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  aliases: z.array(z.string().min(1)).optional(),
  supportsEffort: z.boolean(),
  supportedReasoningEfforts: z.array(codexEffortSchema).min(1).max(32),
  supportsFastMode: z.boolean(),
}).strict()

export const codexModelPolicySchema = z.object({
  hiddenModelIds: z.array(z.string().min(1)).optional(),
  models: z.array(modelSchema).min(1),
  roles: z.object({
    conversation: z.string().min(1),
    background: z.string().min(1),
  }).strict(),
}).strict().superRefine((value, ctx) => {
  const names = new Set<string>()
  for (const [index, model] of value.models.entries()) {
    for (const name of [model.id, ...(model.aliases ?? [])]) {
      if (names.has(name)) {
        ctx.addIssue({ code: "custom", path: ["models", index], message: `Duplicate model ID or alias: ${name}` })
      }
      names.add(name)
    }
  }
  const ids = new Set(value.models.map((model) => model.id))
  for (const [role, id] of Object.entries(value.roles)) {
    if (!ids.has(id)) {
      ctx.addIssue({ code: "custom", path: ["roles", role], message: `Role must reference a selectable model: ${id}` })
    }
  }
})

export type CodexModelPolicy = z.infer<typeof codexModelPolicySchema>

export const codexModelPolicyFileSchema = z.object({
  schemaVersion: z.literal(1),
  policy: codexModelPolicySchema,
}).strict()

export interface CodexModelPolicySnapshot {
  schemaVersion: 1
  revision: string
  policy: CodexModelPolicy
  source: "builtin" | "local" | "last-good"
  filePath: string
  warning: string | null
  catalogVersion?: string
  refreshedAt?: number
  newModelIds?: string[]
  canRestore: boolean
}

export interface CodexModelCandidate {
  model: CodexModelPolicy["models"][number]
  available: boolean
  disabledReason?: string
}

export interface CodexModelSelectionDraft {
  id: string
  baseRevision: string
  fetchedAt: string
  expiresAt: string
  cliVersion: string
  candidates: CodexModelCandidate[]
  selectedModelIds: string[]
  roles: CodexModelPolicy["roles"]
  warnings: string[]
}

export interface CodexModelSelection {
  draftId: string
  modelIds: string[]
  roles: CodexModelPolicy["roles"]
}

// The bundled policy remains a recovery baseline. Effective policy is replaced
// in place so existing imports of the catalog and roles stay synchronized.
export const BUNDLED_CODEX_MODEL_POLICY = codexModelPolicySchema.parse(policy)
export const CODEX_MODEL_POLICY = structuredClone(BUNDLED_CODEX_MODEL_POLICY)
