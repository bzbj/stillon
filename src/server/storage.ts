import { spawn } from "node:child_process"
import path from "node:path"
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

export function storageHandler(store: EventStore, custom: boolean, busy: () => boolean) {
  let running = false
  let preview: { token: string, action: string, ids: Set<string>, days: number, expires: number } | undefined
  const result = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
  return async (req: Request) => {
    let exclusive = false
    try {
      const { action, days, token, selected } = await req.json() as { action: string, days: number, token: string, selected: string[] }
      const readOnly = action === "location" || action === "scan"
      if (!readOnly) {
        if (running) return result({ error: "Maintenance is busy. Try again shortly." }, 409)
        running = exclusive = true
      }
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
      if (readOnly) return result({
        canMove,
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
    } finally { if (exclusive) running = false }
  }
}
