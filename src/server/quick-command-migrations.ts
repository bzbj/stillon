import { createHash } from "node:crypto"
import { DEFAULT_QUICK_COMMANDS } from "../shared/quick-command-defaults"
import { normalizeQuickCommands } from "../shared/quick-commands"

// Complete shipped prompt fingerprints from earlier defaults. Match both
// the built-in ID and exact text so even a one-character user edit survives.
// Historical text lives in test-fixtures/legacy-workspace-presets.json, outside
// the client bundle. Workspace-specific copies remain user-owned.
const LEGACY_PROMPTS: Readonly<Record<string, readonly string[]>> = {
  "set-up-agent-workspace": [
    "76ace4e39050acaf90fba7c1775d977ef4337ed659589f1f36346b0ac5400a06",
    "3859c6d0c7c4d168015264321b2a271f3fd235281da77dae333348d766aad265",
  ],
  "continue-work": ["793d26f80577662610549247346046c59d38c54c488f9c767144f0399b97a23a"],
  "work-brief": ["2e9f2370c68249c756440ade388a24b594c4d4495fb6b3a5466373d437b860fb"],
  "prepare-handoff": ["5afc86b8522c616a1a48541ef64c545222d60662221399ebcb85216caf304199"],
  "dreaming": ["03643a33949b570590f2abb3ab07cd0ba2b8c13fa2bfb97cc979a789af27aa95"],
  "organize-workspace": [
    "fad8d0fcfcd713361e1c57110f21624dd701422f2aa4afd25d56d3852371c144",
    "6353892c49dc20a48a4b2be9b127069d76b93d8ec05d017d65486344521a00ec",
    "956c9110da2b7ebec48bfd9b8eb6d75bab79db46e69388dc188116d14a5218b4",
    "4eca30d72b80ed94f2686eee331f809c21e87fe07d0ec2004823beb8030a0591",
  ],
}

export function migrateQuickCommandDefaults(value: unknown) {
  const settings = normalizeQuickCommands(value)
  // Only replace untouched shipped actions. A custom label, description or body
  // is an explicit edit. Never restore a deleted list or mutate workspace copies.
  const stock = [
    ["dreaming", "Run Dreaming (Review Recent Work)", "Review recent work once and save key decisions and lessons for next time.", "2db82a7ae2ed62b32793ded2d1b6f2f06a5568d2b49781e60960734ca1339b0d"],
    ["setup-workspace", "Set Up Workspace", "Define this workspace’s purpose, instructions and working preferences.", "95e95a440122102e34cc7d1a98186d593117c6b5e212269c3a9e0b2234cc7346"],
    ["organize-workspace", "Organize Files", "Organize files and folders and archive earlier versions after approval.", "258a4f9baf5ea6e4bc0cbc671dee82eed98071bea295005e99dca723cbf40abf"],
    ["dreaming", "Update Knowledge Base", "Build linked, source-backed knowledge from this workspace's materials.", "52a7076b0d5495f1c0ecc590d5f2af466ca3485a9ad47da92a77be6e9c06c73d"],
    ["dreaming", "Update Knowledge Base", "Build linked, source-backed knowledge from this workspace's materials.", "f5f835810262548d268bc8245a36b51b09a5f10352f0b258d74facbbffcda1c3"],
    ["dreaming", "Update Knowledge Base", "Build linked, source-backed knowledge from this workspace's materials.", "666a42335519b4af91728ee3633e2da1fa2920d5256ff3f339381c4cefdd5239"],
    ["organize-workspace", "Organize Workspace", "Set up or tidy this folder for ongoing work with agents.", "218bb252c7a78e95d77c7bacc12832d84b9c14511daab4c2e243ca219dbe32bb"],
    ["prepare-handoff", "Prepare Handoff", "Organize the context someone needs to take over.", "1905fd8c763490fca0335507e0ed7feea059cb2158378f57246f2df14a506191"],
    ["dreaming", "Dreaming", "Build linked, source-backed knowledge from this workspace's materials.", "52a7076b0d5495f1c0ecc590d5f2af466ca3485a9ad47da92a77be6e9c06c73d"],
  ] as const
  let setup = settings.global.some(item => item.id === "setup-workspace")
  const upgraded = settings.global.flatMap(command => {
    const hash = createHash("sha256").update(command.prompt).digest("hex")
    if (stock.some(([id, name, description, digest]) => command.id === id && command.name === name &&
        command.description === description && (hash === digest || LEGACY_PROMPTS[id]?.includes(hash)))) {
      if (command.id === "prepare-handoff") return []
      const replacement = { ...DEFAULT_QUICK_COMMANDS.find(item => item.id === command.id)! }
      if (command.id === "organize-workspace" && command.name === "Organize Workspace" && !setup) {
        setup = true
        return [{ ...DEFAULT_QUICK_COMMANDS[0]! }, replacement]
      }
      return [replacement]
    }
    const fingerprints = Object.hasOwn(LEGACY_PROMPTS, command.id) ? LEGACY_PROMPTS[command.id] : undefined
    if (!fingerprints?.includes(hash)) return command
    const current = DEFAULT_QUICK_COMMANDS.find(item => item.id === command.id)
    return current ? { ...command, prompt: current.prompt } : command
  })
  if (upgraded.length <= 100) settings.global = upgraded
  return settings
}
