import { describe, expect, test } from "bun:test"
import { dreamTask } from "../shared/workspace-care"
import { defaultQuickCommands } from "../shared/quick-commands"
import preview4Dreaming from "./test-fixtures/preview4-dreaming.json"
import legacyPrompts from "./test-fixtures/legacy-workspace-presets.json"
import { migrateQuickCommandDefaults } from "./quick-command-migrations"

const defaults = defaultQuickCommands().global

describe("workspace entry preset migration", () => {
  for (const legacy of legacyPrompts) {
    test(`migrates or preserves shipped ${legacy.id} from ${legacy.revision} without changing labels or workspace copies`, () => {
      const saved = { id: legacy.id, prompt: legacy.prompt, name: "My label", description: "My description" }
      const input = { global: [saved], workspaces: { workspace: [saved] } }
      const migrated = migrateQuickCommandDefaults(input)
      expect(migrated.global).toEqual([{ ...saved, prompt: defaults.find(item => item.id === legacy.id)?.prompt ?? legacy.prompt }])
      expect(migrated.workspaces.workspace).toEqual([saved])
      expect(input.global[0]!.prompt).toBe(legacy.prompt)
      expect(migrateQuickCommandDefaults(migrated)).toEqual(migrated)
    })
  }

  test("preserves every edited prompt, including single-character changes", () => {
    for (const legacy of legacyPrompts) {
      for (const prompt of [legacy.prompt + " ", legacy.prompt.replace(/work/i, "WORK"), "Only use Agent.md."]) {
        const saved = { id: legacy.id, name: legacy.id, prompt }
        expect(migrateQuickCommandDefaults({ global: [saved] }).global).toEqual([saved])
      }
    }
  })

  test("keeps custom IDs, deletions and reordered lists", () => {
    const original = legacyPrompts.find(item => item.id === "organize-workspace")!
    const commands = [
      { id: "__proto__", name: "Custom", prompt: original.prompt },
      { id: "custom", name: "Custom copy", prompt: original.prompt },
      { id: "prepare-handoff", name: "Custom handoff", prompt: "My handoff rules" },
      { ...defaults[1]!, prompt: original.prompt },
    ]
    const migrated = migrateQuickCommandDefaults({ global: commands })
    expect(migrated.global.slice(0, 3)).toEqual(commands.slice(0, 3))
    expect(migrated.global.map(item => item.id)).toEqual(commands.map(item => item.id))
    expect(migrated.global[3]).toEqual(defaults[1])
    expect(migrateQuickCommandDefaults({ global: [] }).global).toEqual([])
    expect(migrateQuickCommandDefaults(undefined)).toEqual(defaultQuickCommands())
  })
})

test("replaces the shipped workspace actions once and leaves local copies and overrides alone", () => {
  const shipped = {
    id: "organize-workspace", name: "Organize Workspace",
    description: "Set up or tidy this folder for ongoing work with agents.",
    prompt: legacyPrompts.find(item => item.id === "organize-workspace")!.prompt,
  }
  const custom = { ...shipped, id: "custom" }
  const migrated = migrateQuickCommandDefaults({ global: [shipped, custom], workspaces: { mine: [shipped] } })
  expect(migrated.global).toEqual([defaults[0]!, defaults[1]!, custom])
  expect(migrated.workspaces.mine).toEqual([shipped])
  expect(migrateQuickCommandDefaults(migrated)).toEqual(migrated)
  expect(migrateQuickCommandDefaults({ global: [defaults[0]!, shipped] }).global).toEqual(defaults.slice(0, 2))
  expect(defaults.map(item => item.name)).toEqual(["Set Up Workspace", "Organize Files", "Run Dreaming (Review, Reflect & Refine)"])
})

test("Incremental Dreaming defaults are stable and do not touch custom prompts", () => {
  const current = defaults.find(c => c.id === "dreaming")!
  expect(current.prompt).toBe(dreamTask)
  expect(dreamTask).toStartWith("First, read the workspace guidance")
  expect(dreamTask).toContain("when authorized and reversible")
  expect(dreamTask).toContain("since the last Dreaming review")
  expect(current.prompt).not.toContain("one changed topic")
  expect(migrateQuickCommandDefaults({global:[preview4Dreaming]}).global).toEqual([current])
  const previous = { ...current, name: "Run Dreaming (Review Recent Work)", description: "Review recent work once and save key decisions and lessons for next time." }
  expect(migrateQuickCommandDefaults({ global: [previous] }).global).toEqual([current])
  const renamed = { ...previous, name: "My review" }
  expect(migrateQuickCommandDefaults({ global: [renamed] }).global).toEqual([renamed])
  const edited = { ...preview4Dreaming, prompt: preview4Dreaming.prompt + " my rule" }
  expect(migrateQuickCommandDefaults({global:[edited]}).global).toEqual([edited])
})
