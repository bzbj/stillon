import { createHash, randomUUID } from "node:crypto"
import { lstat, rename, rm } from "node:fs/promises"
import path from "node:path"
import { assertPlainDirectory, atomicJson, exists, json, manifest, sameManifest, type Manifest } from "./files"
import type { UpdateState } from "./model"

export async function backupBatch(root: string) {
  try {
    const file = path.join(root, "backup-policy.json")
    if (!(await lstat(file)).isFile()) return
    const policy = await json<{root: string, batch: string | null}>(file)
    if (policy.root === root && policy.batch && /^[0-9a-f-]{36}$/.test(policy.batch)) return policy.batch
  } catch { /* Missing or unreadable consent never authorizes removal. */ }
}

// Call under the update lease. Never inherit a batch across an opt-out.
export async function setBackupPolicy(root: string, enabled: boolean) {
  await atomicJson(path.join(root, "backup-policy.json"), { root, batch: enabled ? randomUUID() : null })
}

export type BackupReview = { id: string, date: string, version: string, bytes: number }
export type Maintenance = { action: "review" | "remove" | "packages", selected: Set<string>, items: BackupReview[], completed: boolean }

export async function verifiedSnapshot(dir: string) {
  const data = path.join(dir, "data")
  const file = path.join(dir, "data-manifest.json")
  await assertPlainDirectory(dir)
  await assertPlainDirectory(data)
  if (!(await lstat(file)).isFile()) throw Error("Missing backup inventory")
  const expected = await json<Manifest>(file)
  if (!Object.keys(expected).length || !sameManifest(expected, await manifest(data))) throw Error("Invalid backup")
  let bytes = 0
  for (const name of Object.keys(expected)) {
    if (name.endsWith("/")) continue
    const info = await lstat(path.join(data, name))
    if (info.nlink === 1) bytes += info.blocks * 512
  }
  const stat = await lstat(data,{bigint:true})
  return { bytes, fingerprint: createHash("sha256").update(String(stat.dev)+":"+String(stat.ino)+":"+JSON.stringify(expected)).digest("hex") }
}

// Only the successful, unique predecessor chain may supply candidates.
// The caller verifies the corresponding runtimes and protects all other references.
export async function manageSnapshots(root: string, rows: UpdateState[], protectedPaths: string[],
  verifiedRuntime: (file: string) => Promise<boolean>, mode?: Maintenance) {
  const batch = await backupBatch(root)
  let valid = 0, inBatch = 0
  for (const row of rows) {
    const dir = path.join(root, "transactions", row.id)
    const data = path.join(dir, "data")
    if (!await exists(data)) continue
    const protect = () => protectedPaths.push(row.oldRuntime)
    const dataKey = path.resolve(data).toLowerCase()
    const inUse = protectedPaths.some(file => {
      const key = path.resolve(file).toLowerCase()
      return key === dataKey || key.startsWith(dataKey + path.sep)
    })
    if (inUse || await exists(path.join(dir, "backup-retirement.json")) || row.phase !== "succeeded" || !row.backupReady || !row.dataExisted || row.reuseProfile ||
        row.dataRestored || (!mode && !batch) || mode?.action === "packages") {
      protect()
      continue
    }
    const eligible = batch && row.backupBatch === batch
    if (!mode && !eligible) { protect(); continue }
    let snapshot: Awaited<ReturnType<typeof verifiedSnapshot>>
    try {
      snapshot = await verifiedSnapshot(dir)
      if (!await verifiedRuntime(row.oldRuntime)) { protect(); continue }
    } catch { protect(); continue }
    const keep = valid++ < 2
    const rotate = eligible && inBatch++ >= 2
    if (keep) {
      protect()
      continue
    }
    const { bytes, fingerprint } = snapshot
    const identity = createHash("sha256").update(JSON.stringify([row.id,row.updatedAt,row.oldRuntime,row.targetTag,fingerprint])).digest("hex")
    if (mode?.action === "review") {
      mode.items.push({ id: identity, date: row.updatedAt, version: row.targetTag, bytes })
      protect()
      continue
    }
    if (!(mode ? mode.selected.has(identity) : rotate && await backupBatch(root) === batch)) {
      protect()
      continue
    }
    // Detach before disposal so a partial removal is never mistaken for a recovery point.
    const marker = path.join(dir, "backup-retirement.json")
    if (await exists(marker) || (await verifiedSnapshot(dir)).fingerprint !== fingerprint) { protect(); continue }
    await atomicJson(marker, { phase: "removing", id: row.id })
    const retired = path.join(dir, "retired-" + randomUUID())
    await rename(data, retired)
    await rm(retired, { recursive: true })
    await atomicJson(marker, { phase: "removed", id: row.id })
  }
}
