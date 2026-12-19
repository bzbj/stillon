import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { SubscriptionUsageProviderSnapshot } from "../../shared/types"
import { UsageComparison } from "./UsagePopover"

const provider: SubscriptionUsageProviderSnapshot = {
  provider: "codex", label: "Codex", status: "available", readinessStatus: "ready", readinessError: null,
  updatedAt: null, source: "fixture", error: null, windows: [
    { id: "weekly", label: "Week", usedPercent: 75 },
    { id: "five_hour", label: "Session", usedPercent: 12.5 },
  ],
}

test("matches remaining quotas by provider and window, excluding model-specific limits", () => {
  const html = renderToStaticMarkup(<UsageComparison snapshot={{ generatedAt: Date.now(), providers: [
    { ...provider, provider: "claude", windows: [
      { id: "fable_weekly", label: "Fable", usedPercent: 1 },
      { id: "weekly", label: "Week", usedPercent: 20 },
    ] },
    provider,
  ] }} />)
  expect(html.replace(/<[^>]+>/g, "")).toMatch(/Codex.*87\.5%.*25%.*Claude.*—.*80%/)
  expect(html.replace(/<[^>]+>/g, "")).not.toContain("99%")
})

test("does not compare expired, stale or mismatched limits", () => {
  const html = renderToStaticMarkup(<UsageComparison snapshot={{ generatedAt: Date.now(), providers: [
    { ...provider, windows: [{ ...provider.windows[0], resetsAt: 1 }, { ...provider.windows[1], windowMinutes: 60 }] },
    { ...provider, provider: "claude", status: "stale" },
  ] }} />)
  expect(html.match(/—/g)).toHaveLength(4)
})
