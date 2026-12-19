import { lstatSync, readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { getRuntimeProfile } from "../shared/branding"

// Per-user, not per runtime. In particular, update probes have their own home.
// The marker survives uninstallation alongside the profile. Never create an
// empty replacement profile when a selected volume is unavailable.
export function parseStorageRoot(value: string) {
  if (!/^[A-Z]:\\StillOn-[0-9a-f]{32}$/.test(value)) {
    throw new Error("Invalid StillOn storage location. Restore the original installation record.")
  }
  return value
}

export function windowsStorageRoot(home = homedir()) {
  if (process.platform !== "win32") return undefined
  const marker = path.join(home, ".stillon-location")
  try {
    if (!lstatSync(marker).isFile()) throw new Error("Invalid StillOn storage record.")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
  const root = parseStorageRoot(readFileSync(marker, "utf8"))
  try {
    if (lstatSync(root).isDirectory() && realpathSync.native(root).toLowerCase() === root.toLowerCase()
      && readFileSync(path.join(root, ".storage-id"), "utf8") === path.basename(root)) return root
  } catch { /* Report a missing or replaced drive consistently. */ }
  throw new Error("StillOn storage is unavailable. Reconnect drive " + root.slice(0, 2) + " and retry.")
}

export function profileHome(home = homedir(), env: Record<string, string | undefined> = process.env) {
  return getRuntimeProfile(env) === "dev" ? home : windowsStorageRoot(home) ?? home
}
