// Adapted from stablyai/orca @ 61fc1ac5548d44b51599ea4b9fdf559e1d468b9d
// agent-session-option-catalog-antigravity.ts and antigravity-model-families.ts.
// MIT, Copyright (c) 2026 Lovecast Inc. See public/orca-license.txt.
type ModelInfo = { modelId: string; name: string }
type AgentSessionOptionChoice = { value: string; label: string }
type AcpAdvertisedEfforts = { efforts: AgentSessionOptionChoice[]; levelVariants?: boolean }

/** agy lists each level of a model family as "<family>-<level>" or "<family>:<level>". */
export const ANTIGRAVITY_EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

export type AntigravityEffortLevel = (typeof ANTIGRAVITY_EFFORT_LEVELS)[number]

export const ANTIGRAVITY_LEVEL_SUFFIX = new RegExp(
  `^(.+)[-:](${ANTIGRAVITY_EFFORT_LEVELS.join('|')})$`
)

export function parseAntigravityLevelModelId(
  modelId: string
): { family: string; separator: '-' | ':'; level: AntigravityEffortLevel } | null {
  const match = ANTIGRAVITY_LEVEL_SUFFIX.exec(modelId)
  if (!match) {
    return null
  }
  const family = match[1]
  const separator = modelId[family.length] === ':' ? ':' : '-'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: regex only matches ANTIGRAVITY_EFFORT_LEVELS.
  return { family, separator, level: match[2] as AntigravityEffortLevel }
}

const EFFORT_LABELS: Readonly<Record<AntigravityEffortLevel, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

function effortLabel(name: string, level: AntigravityEffortLevel): string {
  return /\(([^()]+)\)$/.exec(name)?.[1] ?? EFFORT_LABELS[level]
}

function familyLabel(name: string, separator: '-' | ':', level: AntigravityEffortLevel): string {
  const stripped = name.replace(/\s*\([^()]+\)$/, '')
  if (stripped !== name) {
    return stripped
  }
  const suffix = `${separator}${level}`
  return separator === ':' && stripped.endsWith(suffix)
    ? stripped.slice(0, -suffix.length)
    : stripped
}

function collectOrderedEfforts(
  levels: ReadonlyMap<AntigravityEffortLevel, string>
): AgentSessionOptionChoice[] {
  return ANTIGRAVITY_EFFORT_LEVELS.flatMap((value) => {
    const label = levels.get(value)
    return label !== undefined ? [{ value, label }] : []
  })
}

function antigravityFamilyEfforts(models: readonly ModelInfo[]) {
  const ids = new Set<string>()
  const colonByFamily = new Map<string, Map<AntigravityEffortLevel, string>>()
  const hyphenByFamily = new Map<string, Map<AntigravityEffortLevel, string>>()
  for (const model of models) {
    ids.add(model.modelId)
    const parsed = parseAntigravityLevelModelId(model.modelId)
    if (!parsed) {
      continue
    }
    const target = parsed.separator === ':' ? colonByFamily : hyphenByFamily
    let levels = target.get(parsed.family)
    if (!levels) {
      levels = new Map()
      target.set(parsed.family, levels)
    }
    if (!levels.has(parsed.level)) {
      levels.set(parsed.level, effortLabel(model.name, parsed.level))
    }
  }
  const result = new Map<string, AcpAdvertisedEfforts>()
  for (const [family, levels] of hyphenByFamily) {
    if (!ids.has(family) && levels.size > 0) {
      result.set(family, { efforts: collectOrderedEfforts(levels) })
    }
  }
  // Colon variants outrank hyphen variants for the same family.
  for (const [family, levels] of colonByFamily) {
    if (levels.size > 1) {
      result.set(family, { efforts: collectOrderedEfforts(levels), levelVariants: true })
    }
  }
  return result
}

export function antigravityModelChoices(
  models: readonly Pick<ModelInfo, 'modelId' | 'name'>[]
): { id: string; label: string }[] {
  const ids = new Set(models.map((model) => model.modelId))
  const levels = new Map<string, number>()
  for (const model of models) {
    const parsed = parseAntigravityLevelModelId(model.modelId)
    if (parsed && (parsed.separator === ':' || !ids.has(parsed.family))) {
      levels.set(parsed.family, (levels.get(parsed.family) ?? 0) + 1)
    }
  }
  const choices = new Map<string, string>()
  for (const model of models) {
    const parsed = parseAntigravityLevelModelId(model.modelId)
    if (
      parsed &&
      (parsed.separator === ':' || !ids.has(parsed.family)) &&
      (levels.get(parsed.family) ?? 0) > 1
    ) {
      if (!choices.has(parsed.family)) {
        choices.set(parsed.family, familyLabel(model.name, parsed.separator, parsed.level))
      }
    } else {
      choices.set(model.modelId, model.name)
    }
  }
  return [...choices].map(([id, label]) => ({ id, label }))
}

type Model = { id: string; label: string }

function resolveFamilies(models: Model[]) {
  const entries = models.map(({id, label}) => ({modelId: id, name: label}))
  const families = antigravityFamilyEfforts(entries)
  return antigravityModelChoices(entries).map(choice => {
    const family = families.get(choice.id)
    const direct = models.some(m => m.id === choice.id)
    const levels = family?.efforts ?? []
    const fallback = direct ? choice.id : models.find(m => {
      const parsed = parseAntigravityLevelModelId(m.id)
      return parsed?.family === choice.id && parsed.separator === (family?.levelVariants ? ":" : "-")
    })?.id
    return { choice, levels, fallback, separator: family?.levelVariants ? ":" : "-" }
  })
}

export function agyCatalog(models: Model[]) {
  return resolveFamilies(models).map(({choice, levels, fallback}) => ({
    ...choice, supportsEffort: levels.length > 0,
    efforts: [{ id: "default", label: fallback === choice.id ? "Model default" : `Default (${parseAntigravityLevelModelId(fallback ?? "")?.level})` },
      ...levels.map(({value, label}) => ({id: value, label}))],
  }))
}

// Resolve again against the live session so a stale menu never sends an
// unadvertised model or silently substitutes another effort.
export function agyTarget(models: Model[], model: string, effort = "default") {
  if (model === "default") return effort === "default" ? model : undefined
  const family = resolveFamilies(models).find(item => item.choice.id === model)
  if (!family) return
  if (effort === "default") return family.fallback
  if (family.levels.some(level => level.value === effort)) return model + family.separator + effort
}
