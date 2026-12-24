import type { AgentProvider } from "./types"

export interface ProviderSetupStatus {
  provider: AgentProvider
  state: "missing" | "signed-out" | "ready" | "error"
  installed: boolean
  executable?: string
  version?: string
  source?: "StillOn" | "Codex App" | "ChatGPT" | "External"
  managedUpdate?: string
  message?: string
  platform: string
  canSelectExecutable?: boolean
  canOpenTerminal: boolean
}

export const PROVIDER_SETUP_GUIDES = {
  codex: "https://developers.openai.com/codex/cli",
  claude: "https://code.claude.com/docs/en/setup",
  agy: "https://antigravity.google/docs/cli/",
  gemini: "https://geminicli.com/docs/get-started/installation/",
  deepseek: "https://www.deepseek.com/harness/",
} as const
