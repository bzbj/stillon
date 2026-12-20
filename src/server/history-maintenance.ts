import path from "node:path"
import type { EventStore } from "./event-store"
import { assertPlainDirectory, exists, json } from "./updater/files"
import { desktopTransitionPending, newerRelease, updateRoot, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "./updater/model"

// Older readers cannot decode stillonDeflateV1. Never opt a profile into
// automatic packing if its immediately preceding runtime is unknown or too old.
export async function historyReady(root: string, data: string, instance: string) {
  const read = <T>(name: string) => json<T>(path.join(root, name + ".json"))
  await assertPlainDirectory(root)
  if (await exists(path.join(root, "worker.lock")) || await exists(path.join(root, "request.json")) ||
      await desktopTransitionPending(root)) return false
  const deployment = await read<UpdateDeployment>("deployment")
  if (deployment.root !== root || deployment.dataRoot !== path.dirname(data) ||
      data !== path.join(deployment.dataRoot, "data")) return false
  const desktop = await read<{phase:string, runtime:string}>("desktop")
  const runner = await read<UpdateRunnerStatus>("runner")
  const control = await read<UpdateControl>("control")
  if (desktop.phase !== "installed" || control.paused !== false || runner.stopped || runner.error ||
      runner.instance !== instance || runner.runtime !== control.runtime) return false
  if (await exists(path.join(root, "setup.json")) && (await read<{phase:string}>("setup")).phase !== "enabled") return false
  if (await exists(path.join(root, "state.json"))) {
    const state = await read<UpdateState>("state")
    if (state.phase !== "succeeded" || state.newRuntime !== control.runtime || state.dataRestored ||
        !state.oldRuntime.startsWith(path.join(root, "releases") + path.sep) ||
        path.normalize(state.oldRuntime) !== state.oldRuntime) return false
    await assertPlainDirectory(state.oldRuntime)
    const previous = await json<{version:string}>(path.join(state.oldRuntime, "package.json"))
    if (newerRelease("0.8.10", previous.version)) return false
  } else if (desktop.runtime !== control.runtime) return false
  for (const dir of [deployment.dataRoot, data, path.join(data, "transcripts")]) await assertPlainDirectory(dir)
  return true
}

// Walk the existing chat index once per cycle. At most one transcript per
// idle tick. No work on startup, no directory discovery or persistent queue.
export function historyMaintenance(store: EventStore, instance: string, busy: () => boolean, root = updateRoot) {
  let nextCycle = 0
  let queue: Iterator<string> | undefined
  return async function tick() {
    if (busy() || Date.now() < nextCycle) return
    queue ??= store.inactiveHistoryIds(30)
    const item = queue.next()
    if (item.done) {
      queue = undefined
      nextCycle = Date.now() + 86400000
      return
    }
    if (await historyReady(root(), store.dataDir, instance) && !busy()) {
      await store.saveHistorySpace(30, false, busy, new Set([item.value]))
    }
  }
}
