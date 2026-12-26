import { expect, test } from "bun:test"
import { sha256, type RuntimeBundle } from "./bundle"
import { PROFILE_CONTRACT, PROFILE_CONTRACT_FILE, reversibleProfile } from "./profile-contract"

function build(version: string): RuntimeBundle {
  const file = (bytes: string) => ({ sha256: sha256(bytes), size: bytes.length, executable: false })
  return { schema: 1, version, revision: "a".repeat(40), buildId: version + "-mac", platform: "darwin",
    architecture: "arm64", bunVersion: "1.3.14", minimumUpdaterProtocol: 1,
    files: { ...Object.fromEntries(["src/server/event-store.ts", "src/server/app-settings.ts", "src/server/schedule-store.ts",
      "src/server/workspace-events.ts", "src/server/server.ts", "bun.lock", "runtime/connect.json", "bin/stillon"]
      .map(name => [name, file(name)])), [PROFILE_CONTRACT_FILE]: file(PROFILE_CONTRACT),
      "dist/client/index.html": file(version), "src/server/updater/control.ts": file(version) } }
}

test("a reviewed program-only switch requires the same data code, format, architecture and runtime", () => {
  const old = build("0.9.7")
  const next = build("0.9.8")
  expect(reversibleProfile(old, next)).toBe(true)
  expect(reversibleProfile(undefined, next)).toBe(false)
  expect(reversibleProfile(old, old)).toBe(false)
  expect(reversibleProfile(next, old)).toBe(false)
  expect(reversibleProfile({ ...old, architecture: "x64" }, next)).toBe(false)
  expect(reversibleProfile({ ...old, bunVersion: "1.2.3" }, next)).toBe(false)
  for (const file of ["src/server/workspace-events.ts", "src/server/app-settings.ts", "src/server/server.ts",
    "bin/stillon", "bun.lock", "runtime/connect.json", PROFILE_CONTRACT_FILE]) {
    const changed = structuredClone(next)
    changed.files[file].sha256 = "b".repeat(64)
    expect(reversibleProfile(old, changed)).toBe(false)
    delete changed.files[file]
    expect(reversibleProfile(old, changed)).toBe(false)
  }
})

test("unknown and incompatible pre-contract installations keep the migration path", () => {
  const old = build("0.9.7")
  const next = build("0.9.8")
  delete old.files[PROFILE_CONTRACT_FILE]
  expect(reversibleProfile(old, next)).toBe(false)
  old.revision = "50afef4e69114596709cf9a1d827fa33efa149ab"
  expect(reversibleProfile(old, next)).toBe(true)
  next.files["src/server/event-store.ts"].sha256 = "c".repeat(64)
  expect(reversibleProfile(old, next)).toBe(false)
  delete next.files[PROFILE_CONTRACT_FILE]
  expect(reversibleProfile(old, next)).toBe(false)
})

test("a legacy revision alone cannot approve unrelated bootstrap changes", () => {
  const old = build("0.9.7")
  const next = build("0.9.8")
  delete old.files[PROFILE_CONTRACT_FILE]
  old.revision = "50afef4e69114596709cf9a1d827fa33efa149ab"
  for (const name of ["src/shared/branding.ts", "src/shared/runtime-profile.ts",
    "src/server/windows-storage.ts", "src/server/server.ts"]) {
    const changed = structuredClone(next)
    changed.files[name] = { size: 1, sha256: sha256("x"), executable: false }
    expect(reversibleProfile(old, changed)).toBe(false)
  }
})

test("changes to prompts, agent transport and UI do not require copying the profile", () => {
  const old = build("0.9.8")
  const next = build("0.9.9")
  old.files["src/server/agent.ts"] = old.files["bin/stillon"]
  next.files["src/server/agent.ts"] = next.files["bun.lock"]
  old.files["src/server/old-prompt.ts"] = old.files["bun.lock"]
  next.files["src/server/new-prompt.ts"] = next.files["bun.lock"]
  next.files["src/shared/protocol.ts"] = next.files["bun.lock"]
  expect(reversibleProfile(old, next)).toBe(true)
})

test("unreviewed storage changes still require recovery protection in either direction", () => {
  const old = build("0.9.8")
  const next = build("0.9.9")
  for (const name of ["src/server/new-store.ts", "src/server/brand-migration.ts", "src/server/connect/operations.ts",
    "src/server/workspace-selection.ts", "src/server/task-followup.ts", "src/server/team-at.ts",
    "src/server/workspace-retirement.ts", "src/server/transcript-retention.ts", "src/server/windows-storage.ts"]) {
    const withWriter = (bundle: RuntimeBundle) => ({ ...bundle, files: { ...bundle.files, [name]: bundle.files["bun.lock"] } })
    expect(reversibleProfile(old, withWriter(next))).toBe(false)
    expect(reversibleProfile(withWriter(old), next)).toBe(false)
  }
  expect(reversibleProfile({ ...old, platform: "win32" }, next)).toBe(false)
  const unrecognized = structuredClone(old)
  unrecognized.files[PROFILE_CONTRACT_FILE].sha256 = "0".repeat(64)
  expect(reversibleProfile(unrecognized, next)).toBe(false)
})
