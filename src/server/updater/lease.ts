import { randomUUID } from "node:crypto"
import { link, lstat, mkdir, rename, rmdir, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { atomicJson, exists, json } from "./files"
import { leaseAlive } from "./control"
import type { UpdateDeployment, UpdateLease } from "./model"

interface LeaseWait {
  waitMs: number
  onWait?: () => void | Promise<void>
}

type Owner = UpdateLease & { pid?: number; directory?: string }

async function identity(lock: string) {
  try {
    const info = await lstat(lock, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Unexpected StillOn lock directory. Check the installation before retrying.")
    return { directory: `${info.dev}:${info.ino}`, age: Date.now() - Number(info.mtimeMs) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
}

function ownerRunning(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true
  // Signal 0 is a liveness check only. Even a recycled PID is grounds to wait.
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH" }
}

/** Use this before replacing a helper. A stalled HTTP probe alone does not
 * permit booting out a live process or interrupting a new registration. */
export async function workerActive(root: string) {
  if (await leaseAlive(root)) return true
  const lock = await identity(path.join(root, "worker.lock"))
  if (!lock) return false
  const owner = await json<Owner>(path.join(root, "lease.json")).catch(() => null)
  if (owner?.pid && owner.directory === lock.directory) return ownerRunning(owner.pid)
  return lock.age < 30_000
}

/** A liveness check and a rename are not atomic. Two processes that saw
 * the same abandoned directory must never rename a new owner's lock. Publish
 * a complete owner ticket in one exclusive link, on the same volume. A crash
 * leaves an immutable ticket. Only a dead PID permits the next ticket. */
async function reserveRecovery(lock: string, directory: string) {
  const token = randomUUID()
  const temporary = lock + ".claim-" + token
  await writeFile(temporary, JSON.stringify({ pid: process.pid, token }), { flag: "wx", mode: 0o600 })
  try {
    let key = directory.replace(":", "-")
    const seen = new Set<string>()
    while (!seen.has(key)) {
      seen.add(key)
      const ticket = lock + ".recover-" + key
      try {
        await link(temporary, ticket)
        return ticket
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
        const previous = await json<{ pid: number; token: string }>(ticket).catch(() => null)
        if (!previous || ownerRunning(previous.pid) || !/^[a-f0-9-]{36}$/.test(previous.token)) return
        key = previous.token
      }
    }
  } finally { await unlink(temporary) }
}

async function claim(root: string, lock: string, desktop: boolean) {
  if (await leaseAlive(root)) return false
  try { await mkdir(lock, { mode: 0o700 }); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
  const before = await identity(lock)
  if (!before) return false
  const owner = await json<Owner>(path.join(root, "lease.json")).catch(() => null)
  if (owner?.pid && owner.directory === before.directory) {
    if (ownerRunning(owner.pid)) return false
  } else if (before.age < (desktop ? 5000 : 30000)) return false
  const ticket = await reserveRecovery(lock, before.directory)
  if (!ticket) return false
  try {
    if (await leaseAlive(root) || (await identity(lock))?.directory !== before.directory) return false
    const latest = await json<Owner>(path.join(root, "lease.json")).catch(() => null)
    if (latest?.pid && latest.directory === before.directory && ownerRunning(latest.pid)) return false
    const abandoned = desktop ? lock + "-interrupted-" + randomUUID() : path.join(root, "stale-worker-lock-" + randomUUID())
    await rename(lock, abandoned)
    await mkdir(lock, {mode:0o700})
    return true
  } catch (error) {
    if (["ENOENT","EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) return false
    throw error
  } finally { await unlink(ticket) }
}

/** Older workers still expect the original {port,token} HTTP handshake and paths. */
async function runExclusive(root: string, lock: string, work: () => Promise<void>, wait?: LeaseWait) {
  const desktop = root === lock
  const deadline = Date.now() + (wait?.waitMs ?? 0)
  let notified = false
  while (!await claim(root,lock,desktop)) {
    if (!wait) return
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(desktop
      ? "StillOn is already starting. Reopen it to check progress."
      : "An update is in progress. Reopen StillOn when it finishes.")
    if (!notified) { notified = true; await wait.onWait?.() }
    await Bun.sleep(Math.min(250,remaining))
  }
  const token = randomUUID()
  const file = path.join(root, "lease.json")
  const owner = await identity(lock)
  if (!owner) throw Error("StillOn lock changed before registration.")
  let server: ReturnType<typeof Bun.serve> | undefined
  try {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch(request) { return request.headers.get("authorization") === `Bearer ${token}`
        ? new Response(token) : new Response(null, { status: 403 }) } })
    await atomicJson(file, { port: server.port, token, pid:process.pid, directory:owner.directory })
    await work()
  } finally {
    server?.stop(true)
    // A late callback must never delete another worker's lock.
    if ((await identity(lock))?.directory === owner.directory) {
      if ((await json<Owner>(file).catch(() => null))?.token === token) await unlink(file)
      if (!await exists(file)) await rmdir(lock)
    }
  }
}

export function withWorkerLease(deployment: UpdateDeployment, work: () => Promise<void>, wait?: LeaseWait) {
  return runExclusive(deployment.root,path.join(deployment.root,"worker.lock"),work,wait)
}

export async function withDesktopLease(lock: string, work: () => Promise<void>, wait: LeaseWait = {waitMs:6000}) {
  await mkdir(path.dirname(lock), { recursive:true, mode:0o700 })
  await runExclusive(lock,lock,work,wait)
}
