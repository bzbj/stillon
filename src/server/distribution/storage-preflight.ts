import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { lstat, readdir, statfs } from "node:fs/promises"
import path from "node:path"
import { exists } from "../updater/files"
import type { UpdateDeployment } from "../updater/model"

const MiB = 1024 ** 2
const amount = (bytes:number) => Math.ceil(bytes / MiB) + " MiB"

async function bytes(file:string): Promise<number> {
  const info = await lstat(file)
  if (info.isFile()) return info.size
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Check the data location before upgrading.")
  let total = 0
  for (const child of await readdir(file)) total += await bytes(path.join(file,child))
  return total
}

export async function shortage(dir:string, required:number) {
  let available: number
  if (process.platform === "darwin") {
    // Use the native volume report on both Intel and Apple Silicon. Do not
    // parse the mount point, which can contain spaces or non-ASCII text.
    const { stdout } = await promisify(execFile)("/bin/df", ["-kP", dir], {
      timeout: 10000, env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
    })
    const fields = stdout.split("\n")[1]?.match(/^.+?\s+\d+\s+\d+\s+(-?\d+)\s+\d+%\s/)
    if (!fields) throw Error("Could not verify available disk space. Check the installation drive.")
    available = Number(fields[1]) * 1024
  } else {
    const stat = await statfs(dir)
    available = stat.bavail * stat.bsize
  }
  if (!Number.isFinite(available)) throw Error("Could not verify available disk space.")
  return Math.max(0, required - Math.max(0, available))
}

export async function preflight(deployment:UpdateDeployment, packageBytes:number, move:string|undefined, reuseProfile = false) {
  const {root,dataRoot} = deployment
  // The program-only switch requires neither a data copy nor a directory walk.
  const data = (!reuseProfile || move) && await exists(dataRoot) ? await bytes(dataRoot) : 0
  const reserve = 64 * MiB
  const required = packageBytes + reserve + (move ? 0 : data)
  if (move && await shortage(move, data*2 + reserve)) throw Error("Not enough space for both copies on the destination. Keep your original location.")
  const missing = await shortage(root, required)
  if (missing) throw Error("Free at least "+amount(missing)+" more on the update drive and try again.")
}

// Online updates snapshot into ManagedUpdates and stage a full restore beside
// the profile. Neither copy may depend on a local drive picker or cleanup dialog.
export async function onlinePreflight({ root, dataRoot }: UpdateDeployment, check = shortage) {
  const reserve = 64 * MiB
  const data = await exists(dataRoot) ? await bytes(dataRoot) : 0
  const separate = data > 0 && (await lstat(root)).dev !== (await lstat(dataRoot)).dev
  const missing = await check(root, reserve + data * (separate ? 1 : 2))
  if (missing) throw Error("Free at least " + amount(missing) + " more on the update drive for backup and recovery, then retry the installation.")
  if (separate) {
    const restore = await check(dataRoot, reserve + data)
    if (restore) throw Error("Free at least " + amount(restore) + " more on the data drive for recovery, then retry the installation.")
  }
}

export async function checkUnpackSpace(root: string, size: number) {
  const missing = await shortage(root, size + 64 * MiB)
  if (missing) throw Error("Free at least " + amount(missing) + " more on the update drive to prepare this version.")
}
