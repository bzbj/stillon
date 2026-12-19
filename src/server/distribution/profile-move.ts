import path from "node:path"
import { link, readFile, rename, rm, unlink, writeFile } from "node:fs/promises"
import { copyTree, exists, manifest, sameManifest } from "../updater/files"
import { validateStorageRoot } from "../windows-storage"

// Called only by the desktop transition worker with the original runner paused.
export async function stageProfile(home: string, root: string) {
  const source = path.join(home, ".stillon")
  const backup = path.join(root, "before-upgrade")
  const files = await copyTree(source, backup)
  const copied = await copyTree(backup, path.join(root, ".stillon"))
  if (!sameManifest(files, copied) || !sameManifest(files, await manifest(source))) {
    throw new Error("Profile changed during migration. Original data retained.")
  }
  const marker = path.join(home, ".stillon-data-location")
  const temporary = marker + "." + path.basename(root)
  await writeFile(temporary, root, { flag: "wx", mode: 0o600 })
  // Publish atomically without replacing another installation's marker.
  try { await link(temporary, marker) } finally { await unlink(temporary) }
}

export async function restoreProfile(home: string, root: string) {
  const marker = path.join(home, ".stillon-data-location")
  if (!await exists(marker)) return
  if (await readFile(marker, "utf8") !== root) throw new Error("Storage selection changed during recovery.")
  await unlink(marker)
}

export async function releaseOriginal(home: string, root: string) {
  if (await readFile(path.join(home, ".stillon-data-location"), "utf8") !== root) throw new Error("Storage selection changed.")
  const source = path.join(home, ".stillon")
  const expected = await manifest(path.join(root, "before-upgrade"))
  if (!sameManifest(expected, await manifest(source))) throw new Error("Changed profile retained.")
  const retired = path.join(home, ".stillon-retired-" + path.basename(root))
  if (await exists(retired)) throw new Error("Previous retirement still present.")
  await rename(source, retired)
  if (!sameManifest(expected, await manifest(retired))) throw new Error("Changed profile retained.")
  await rm(retired, { recursive: true })
}

export function checkMove(home: string, root: string) {
  if (process.platform !== "win32" || !/^C:\\/i.test(home) || !root.startsWith("D:")) throw new Error("Unsupported profile move.")
  return validateStorageRoot(root)
}
