import { expect, test } from "bun:test"
import { agyCatalog, agyTarget } from "./agy-models"
import { agyDefaults } from "./types"

test("AGY preserves standalone and base models and resolves only live effort variants", () => {
  const models = ["alpha-low", "alpha-high", "beta", "beta-low", "solo-high", "gamma:high", "gamma:low"]
    .map(id => ({ id, label: id }))
  expect(agyCatalog(models).map(model => model.id)).toEqual(["alpha", "beta", "beta-low", "solo-high", "gamma"])
  expect(agyTarget(models, "alpha", "high")).toBe("alpha-high")
  expect(agyTarget(models, "gamma", "low")).toBe("gamma:low")
  expect(agyTarget(models, "alpha", "max")).toBeUndefined()
  expect(agyTarget(models.slice(1), "alpha", "high")).toBeUndefined()
  expect(agyTarget(models, "beta")).toBe("beta")
  expect(agyTarget(models, "default", "low")).toBeUndefined()
})

test("AGY default effort changes persist and switching models clears stale effort", () => {
  const saved = agyDefaults({ model: "alpha" }, { modelOptions: { reasoningEffort: "high" } })
  expect(saved.agy?.modelOptions.reasoningEffort).toBe("high")
  expect(agyDefaults(saved.agy, { model: "gamma" }).agy?.modelOptions.reasoningEffort).toBe("default")
})
