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

// Also reject changed, added or removed data implementations. Source services,
// location moves and packages with no usable contract retain their migration path.
export function reversibleProfile(old: RuntimeBundle | undefined, next: RuntimeBundle) {
  if (!old || !declaresContract(next) || old.platform !== next.platform || old.architecture !== next.architecture ||
      !newerRelease(next.version,old.version) || old.bunVersion !== next.bunVersion) return false
  const legacy = !declaresContract(old)
  if (legacy && (old.files[PROFILE_CONTRACT_FILE] || !reviewedLegacy(old))) return false
  if (!["src/server/event-store.ts", "src/server/app-settings.ts", "src/server/schedule-store.ts",
    "src/server/workspace-events.ts", "bun.lock"].every(name => old.files[name] && next.files[name])) return false
  const startupApproved = legacy && reviewedStartup(old, next)
  for (const name of new Set([...Object.keys(old.files), ...Object.keys(next.files)])) {
    if (startupApproved && startupFiles.includes(name)) continue
    if (name.startsWith("src/server/updater/") || name.startsWith("src/server/distribution/") || name.startsWith("src/server/service/")) continue
    if (name === "runtime/connect.json" || name === "bun.lock" || name.startsWith("src/") || name.startsWith("bin/")) {
      if (old.files[name]?.sha256 !== next.files[name]?.sha256) return false
    }
  }
  return true
}
