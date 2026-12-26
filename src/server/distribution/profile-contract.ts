import { sha256, type RuntimeBundle } from "./bundle"
import { newerRelease } from "../updater/model"

// Sealed inside the package's file inventory. Change the format whenever
// older runtimes cannot read and safely append data written by this release.
export const PROFILE_CONTRACT_FILE = "runtime/profile-contract.json"
export const PROFILE_CONTRACT = JSON.stringify({ schema: 1, dataFormat: 1, isolatedActivation: 1 }) + "\n"

function declaresContract(bundle: RuntimeBundle) {
  return bundle.files[PROFILE_CONTRACT_FILE]?.sha256 === sha256(Buffer.from(PROFILE_CONTRACT))
}

// The two released pre-contract builds share a data implementation. The last
// entry is a local build from the exact same source tree as the 0.9.7 release.
function reviewedLegacy(bundle: RuntimeBundle) {
  return (bundle.version === "0.9.6" && bundle.revision === "753559107d44427e651b04a5e603e5d9516401b0") ||
    (bundle.version === "0.9.7" && ["50afef4e69114596709cf9a1d827fa33efa149ab","c6ce5199484739568525e52d1411d64eac42d99b"].includes(bundle.revision))
}

// Startup wires up the application, settings and Connect. The boot changes
// bridging the two legacy releases were reviewed against both source trees.
// Pin their file hashes as a set (LF and Windows CRLF). A future change here
// must be reviewed explicitly before allowing the same legacy exception.
const startupFiles = ["src/shared/branding.ts", "src/shared/runtime-profile.ts",
  "src/server/windows-storage.ts", "src/server/server.ts"]
const reviewedStartupPairs = new Set([
  "9173c73695b7b6bd08339cdf0b0a893e9a714a4e45724dfe98a58039ab2c458f",
  "4ffa59cbf663d42f0a8a42e44b3b238f1d7d53bc2ce905252e39927d89b958bf",
  // Same data startup with the separate, opt-in signed interface cache.
  "8f7a20951ae9d3864f58bbbdc05248a92103db77023896c3a97ee8fedcaedf6c",
  "359bfb36197675354638445591b06f8ff8925d70308ccd74ea9ea61b04950d0b",
])

function reviewedStartup(old: RuntimeBundle, next: RuntimeBundle) {
  const pairs = startupFiles.map(name => [name, old.files[name]?.sha256, next.files[name]?.sha256])
  return reviewedStartupPairs.has(sha256(JSON.stringify(pairs)))
}

// The 0.9.8 writers add optional settings, transcript fields and SQLite tables
// or nullable columns. Older writers can still append to their original rows.
// Review the entire transition as one unit, never individual files in isolation.
const profileFiles = [
  ...startupFiles,
  "src/server/app-settings.ts", "src/server/event-store.ts", "src/server/workspace-events.ts", "src/server/transcript-pager.ts",
  "src/server/workspace-selection.ts", "src/server/workspace-retirement.ts", "src/server/team-at.ts", "src/server/task-followup.ts",
  "src/server/delegation-tools.ts", "src/server/connect/connector.ts", "src/server/uploads.ts",
]
const reviewedProfilePairs = new Set([
  // Desktop 0.9.6 / 0.9.7 to 0.9.8, LF and CRLF respectively.
  "75f3ac9bd3a80baa0fadd80e58bbed265244cca53103d1d5de42084e85ba5965",
  "8f4832a7d7bb482267c3b091248ebc1afa36c6295d959320a2c17cf270bd742e",
  // 0.9.8 Beta 1 to 0.9.8 (macOS).
  "b77acfc9f270962dfa102a3256f5be2c09c954dfbd2f3be22f625c70838cdc7e",
])

// Keep unrelated agent, transport and presentation changes out of the decision.
// New profile writers must join this inventory before shipping.
const storageFiles = new Set([
  "bun.lock", "runtime/connect.json",
  "src/server/paths.ts", "src/server/brand-migration.ts", "src/server/quick-command-migrations.ts",
  "src/server/storage.ts", "src/server/storage-history.ts", "src/server/history-maintenance.ts",
  "src/server/transcript-retention.ts", "src/server/connect/operations.ts",
  "src/server/keybindings.ts", "src/server/appearance-assets.ts", "src/server/provider-cli-settings.ts",
  "src/server/codex-model-policy-manager.ts", "src/server/claude-model-policy-manager.ts",
])

export function reversibleProfile(old: RuntimeBundle | undefined, next: RuntimeBundle) {
  if (!old || !declaresContract(next) || old.platform !== next.platform || old.architecture !== next.architecture ||
      !newerRelease(next.version,old.version) || old.bunVersion !== next.bunVersion) return false
  const legacy = !declaresContract(old)
  if (legacy && (old.files[PROFILE_CONTRACT_FILE] || !reviewedLegacy(old))) return false
  if (!["src/server/event-store.ts", "src/server/app-settings.ts", "src/server/schedule-store.ts",
    "src/server/workspace-events.ts", "bun.lock"].every(name => old.files[name] && next.files[name])) return false
  for (const name of new Set([...Object.keys(old.files), ...Object.keys(next.files)])) {
    if (old.files[name]?.sha256 === next.files[name]?.sha256) continue
    if (profileFiles.includes(name)) continue
    if (storageFiles.has(name) || name.startsWith("bin/") || /-store\.ts$/.test(name)) return false
  }
  const startupApproved = legacy && reviewedStartup(old, next)
  if (profileFiles.every(name => (startupApproved && startupFiles.includes(name)) ||
      old.files[name]?.sha256 === next.files[name]?.sha256)) return true
  const pairs = profileFiles.map(name => [name, old.files[name]?.sha256, next.files[name]?.sha256])
  return reviewedProfilePairs.has(sha256(JSON.stringify(pairs)))
}
