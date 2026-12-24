import { useSyncExternalStore } from "react"

const PROGRESS_KEY = "stillon:onboarding-progress-v1"
const COMPLETE_KEY = "stillon:setup-complete-v1"
const LAST_KEY = "stillon:last-settings-section-v1"
const CHANGED = "stillon:settings-navigation-changed"
const sections = ["advanced", "providers", "usage", "skills", "appearance", "remote", "about"]
let completedInMemory = false
let lastInMemory = "providers"

function landingSection(section: string) {
  if (["network", "integrations", "addons", "storage"].includes(section)) return "advanced"
  if (["sound", "keybindings", "preferences"].includes(section)) return "appearance"
  return section
}

export function isSetupComplete() {
  if (typeof window === "undefined") return false
  try {
    if (completedInMemory || localStorage.getItem(COMPLETE_KEY) === "1") return true
    const progress = JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? "{}")
    return (progress.nameConfirmed === true && (progress.codexChecked === true || progress.claudeChecked === true || progress.deepseekChecked === true || progress.geminiChecked === true || progress.agyChecked === true))
  } catch { return completedInMemory }
}
export function finishSetup() {
  completedInMemory = true
  try { localStorage.setItem(COMPLETE_KEY, "1") } catch { /* Keep navigation usable without storage. */ }
  window.dispatchEvent(new Event(CHANGED))
}
export function rememberSettingsSection(section: string) {
  section = landingSection(section)
  if (!sections.includes(section)) return
  lastInMemory = section
  try { localStorage.setItem(LAST_KEY, section) } catch { /* Use the current tab's fallback. */ }
}
export function settingsLandingPath() {
  if (!isSetupComplete()) return "/settings/welcome"
  let last = lastInMemory
  try { last = localStorage.getItem(LAST_KEY) ?? last } catch { /* Use the in-memory fallback. */ }
  last = landingSection(last)
  return `/settings/${sections.includes(last) ? last : "providers"}`
}
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener)
  window.addEventListener(CHANGED, listener)
  return () => { window.removeEventListener("storage", listener); window.removeEventListener(CHANGED, listener) }
}
export function useSetupComplete() {
  return useSyncExternalStore(subscribe, isSetupComplete, () => false)
}
