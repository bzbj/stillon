export interface CodexSourcesStatus {
  mode: "auto" | "pinned" | "custom" | "environment"
  fallback?: boolean
  automatic: string
  candidates: { id: string; label: string; version: string; path: string; updatable: boolean; current: boolean; newer: boolean }[]
}
