import { spawn } from "node:child_process"
import path from "node:path"
import os from "node:os"
import { windowsStorageRoot } from "./windows-storage"
import { updateRoot, type UpdateDeployment } from "./updater/model"
import { assertPlainDirectory, exists, json } from "./updater/files"
import type { EventStore } from "./event-store"

// Compare only separator spellings. Do not fold case or resolve aliases,
// parent segments or links when deciding which installation can be managed.
export function storagePath(value: string, platform = process.platform) {
  return platform === "win32" ? value.replaceAll("/", "\\") : value
}

export function storageHandler(store: EventStore, custom: boolean, busy: () => boolean) {
  let running = false
  const result = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
  return async (req: Request) => {
    let exclusive = false
    try {
      const { action } = await req.json() as { action: string }
      const profile = storagePath(custom ? store.dataDir : path.dirname(store.dataDir))
      // The active path is already known. Don't block display on installation or drive checks.
      if (action === "profile") return result({ profile, checkMove: process.platform === "win32" && !custom })
      if (!["location", "scan", "move"].includes(action)) return result({ error: "Unsupported action." }, 400)
      const readOnly = action === "location" || action === "scan"
      if (!readOnly) {
        if (running) return result({ error: "Maintenance is busy. Try again shortly." }, 409)
        running = exclusive = true
      }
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
      if (readOnly) return result({ canMove, profile, managed: !!managed })
      return result({error:"Move unavailable. Check the update status and try again."},409)
    } catch {
      return result({error:"Storage changed or could not be verified. Refresh and try again."},409)
    } finally { if (exclusive) running = false }
  }
}
