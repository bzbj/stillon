import { spawn } from "node:child_process"
import path from "node:path"
import { lstat, readdir } from "node:fs/promises"
import os from "node:os"
import { windowsStorageRoot } from "./windows-storage"
import { randomUUID } from "node:crypto"
import { updateRoot, type UpdateDeployment, type UpdateState } from "./updater/model"
import { assertPlainDirectory, exists, json } from "./updater/files"
import { withWorkerLease } from "./updater/lease"
import { collect } from "./updater/retention"
import { backupBatch, setBackupPolicy, type Maintenance } from "./updater/backup-policy"
import type { EventStore } from "./event-store"

// Compare only separator spellings. Do not fold case or resolve aliases,
// parent segments or links when deciding which installation can be managed.
export function storagePath(value: string, platform = process.platform) {
  return platform === "win32" ? value.replaceAll("/", "\\") : value
}

type Group = "user" | "packages" | "backups"

export async function inventory(profile: string, root?: string, app?: string, signal?: AbortSignal) {
  const totals = { user: 0, packages: 0, backups: 0, partial: false }
  const seen = new Set<string>()
  const incomplete = new Set<Group>()
  function failed(file: string, group: Group) {
    totals.partial = true
    incomplete.add(group)
    if (root && (file === root || /^transactions([/\\][^/\\]+)?$/.test(path.relative(root, file)))) incomplete.add("backups")
  }
  async function walk(file: string, group: Group, optional = false) {
    signal?.throwIfAborted()
    try {
      const stat = await lstat(file, { bigint: true })
      if (stat.isSymbolicLink()) { failed(file, group); return }
      const key = stat.dev + ":" + stat.ino
      if (seen.has(key)) return
      seen.add(key)
      if (stat.isFile()) {
        totals[group] += Number(stat.blocks * 512n)
      } else if (stat.isDirectory()) {
        for (const name of await readdir(file)) {
          const child = path.join(file, name)
          const backup = root && /^transactions[/\\][^/\\]+[/\\](data|after-failed-update|data-manifest\.json|recovery-prestart-.*|retired-.*)$/.test(path.relative(root, child))
          await walk(child, backup ? "backups" : group)
        }
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (!optional || (error as NodeJS.ErrnoException).code !== "ENOENT") failed(file, group)
    }
  }
  await walk(profile, "user")
  if (root) {
    await walk(root, "packages")
    for (const name of ["Transport", "Agent"]) await walk(path.join(path.dirname(root),name),"packages",true)
    if (/^StillOn-[a-f0-9]{32}$/.test(path.basename(path.dirname(profile)))) {
      await walk(path.join(path.dirname(profile),"before-upgrade"),"backups",true)
    }
  }
  if (app) await walk(app, "packages")
  return { ...totals, incomplete: [...incomplete] }
}

export function storageHandler(store: EventStore, custom: boolean, busy: () => boolean) {
  let running = false
  let preview: { token: string, action: string, ids: Set<string>, days: number, expires: number } | undefined
  const result = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
  return async (req: Request) => {
    if (running) return result({ error: "Storage is busy. Try again shortly." }, 409)
    running = true
    try {
      const { action, days, token, selected } = await req.json() as { action: string, days: number, token: string, selected: string[] }
      const profile = storagePath(custom ? store.dataDir : path.dirname(store.dataDir))
      await assertPlainDirectory(profile)
      const root = custom ? undefined : updateRoot()
      if (root && await exists(root)) await assertPlainDirectory(root)
      const deployment = root && await exists(path.join(root,"deployment.json"))
        ? await json<UpdateDeployment>(path.join(root,"deployment.json")) : undefined
      const managed = deployment && root && storagePath(deployment.root) === root && storagePath(deployment.dataRoot) === profile
        ? { ...deployment, root, dataRoot: profile } : null
      const installedDrive = managed && process.platform === "win32" ? windowsStorageRoot() : undefined
      const app = !managed ? undefined : process.platform === "darwin" ? path.join(os.homedir(),"Applications","StillOn.app")
        : installedDrive ? path.join(installedDrive,"App") : path.join(process.env.LOCALAPPDATA ?? os.homedir(),"Programs","StillOn")
      const canMove = !!managed && process.platform === "win32" && /^C:\\/i.test(os.homedir()) &&
        profile === path.join(os.homedir(), ".stillon") && !!app && await exists(path.join(app,"StillOn.exe")) &&
        await exists("D:\\") && await exists(path.join(managed.root,"desktop.json"))
      if (action === "move" && canMove && app && !busy()) {
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(STILLON_|CLAUDE_|CODEX_|OPENAI_|ANTHROPIC_)/i.test(key)))
        const child = spawn(path.join(app,"StillOn.exe"), ["--move-data"], {cwd:app, env, detached:true, stdio:"ignore"})
        await new Promise<void>((resolve,reject) => { child.once("error",reject); child.once("spawn",resolve) })
        child.unref()
        return result({})
      }
      if (action === "scan") return result({
        canMove,
        ...await inventory(profile, managed?.root, app, req.signal),
        profile, managed: !!managed, automatic: !!managed && !!await backupBatch(managed.root),
      })
      const plan = preview
      preview = undefined
      const approve = (operation: string) => {
        if (!plan || plan.token !== token || plan.expires < Date.now() || plan.action !== operation) throw Error()
        return plan.ids
      }
      const offer = (ids: string[]) => {
        preview = { action, ids: new Set(ids), token: randomUUID(), days, expires: Date.now()+300000 }
        return preview.token
      }
      if (action === "estimate" || action === "save") {
        if (busy()) return result({error:"Wait for active tasks to finish."},409)
        if (![7,30,90].includes(days) || (action === "save" && plan?.days !== days)) throw Error()
        if (managed && !await exists(path.join(managed.root,"runner.json"))) throw Error()
        await assertPlainDirectory(store.dataDir)
        await assertPlainDirectory(path.join(store.dataDir, "transcripts"))
        const { bytes, ids, skipped } = await store.saveHistorySpace(days, action === "estimate", () => busy() || req.signal.aborted,
          action === "save" ? approve("estimate") : undefined)
        return result({ bytes, count: ids.length, skipped, token: action === "estimate" ? offer(ids) : undefined })
      }
      if (!managed) throw Error()
      let response: Response | undefined
      await withWorkerLease(managed, async () => {
        if (action === "enable" || action === "disable") {
          await setBackupPolicy(managed.root, action === "enable")
          response = result({})
          return
        }
        if (action !== "packages" && action !== "review" && action !== "remove") throw Error()
        if (action === "remove") {
          const ids = approve("review")
          if (!Array.isArray(selected) || !selected.length || selected.some(id => !ids.has(id))) throw Error()
        }
        const mode: Maintenance = { action, selected: new Set(selected), items: [], completed: false }
        await collect(managed.root, await json<UpdateState>(path.join(managed.root, "state.json")), mode)
        if (mode.completed) response = result({ items: mode.items, token: offer(mode.items.map(i=>i.id)) })
      })
      return response ?? result({error:"Maintenance unavailable. Check the update status and try again."},409)
    } catch {
      return result({error:"Storage changed or could not be verified. Refresh and try again."},409)
    } finally { running = false }
  }
}
