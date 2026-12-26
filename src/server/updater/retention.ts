import { manageSnapshots, type Maintenance } from "./backup-policy"
import { lstat, readdir, rm } from "node:fs/promises"
import path from "node:path"
import { bunRelativePath, sha256, verifyBundle, type RuntimeBundle } from "../distribution/bundle"
import type { DesktopTransition } from "../distribution/transition"
import { assertPlainDirectory, exists, json } from "./files"
import { FINISHED_PHASES, type UpdateControl, type UpdateDeployment, type UpdateState } from "./model"

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const desktop = /^desktop-[a-zA-Z0-9.-]{1,100}-([a-f0-9-]{36})$/
const key = (file: string) => path.resolve(file).toLowerCase()
const contains = (parent: string, file: string) =>
  key(file) === key(parent) || key(file).startsWith(key(parent) + path.sep)

async function plain(root: string, file: string) {
  if (!path.isAbsolute(file) || file !== path.normalize(file) || !contains(root, file)) throw Error("Unmanaged path")
  await assertPlainDirectory(root)
  let dir = root
  for (const part of path.relative(root, file).split(path.sep)) {
    if (part === ".." || !part || part.includes(":")) throw Error("Unexpected directory")
    dir = path.join(dir, part)
    await assertPlainDirectory(dir)
  }
}

function managedRelease(root: string, runtime: string) {
  const parts = path.relative(path.join(root, "releases"), runtime).split(path.sep)
  return parts.length === 1
    ? uuid.test(desktop.exec(parts[0])?.[1] ?? "") || /^desktop-stage-[a-f0-9]{32}$/.test(parts[0])
    : parts.length === 2 && uuid.test(parts[0]) && /^v\d+\.\d+\.\d+(?:\.\d+)?$/.test(parts[1])
}

async function matchesController(directory: string, bundle: RuntimeBundle) {
  const names = await readdir(directory)
  if (names.length !== 2) return false
  for (const relative of ["runtime/controller.js", bunRelativePath(bundle.platform)]) {
    const file = path.join(directory, path.basename(relative))
    const stat = await lstat(file)
    if (
      !stat.isFile() ||
      stat.size !== bundle.files[relative].size ||
      sha256(await Bun.file(file).bytes()) !== bundle.files[relative].sha256
    )
      return false
  }
  return true
}

// Called only by the lease owner after committing success. Follow actual switches,
// never version order, directory age or a guessed active version. Keep journals.
export async function collect(root: string, state: UpdateState, mode?: Maintenance) {
  const prepared = !!mode && state.phase === "prepared" && state.prepareOnly
  if ((!prepared && state.phase !== "succeeded") || !uuid.test(state.id)) return
  const yieldToInstaller = () => !mode && exists(root + ".desktop-lock")
  if (await yieldToInstaller() || await exists(path.join(root, "request.json"))) return
  const read = <T>(name: string) => json<T>(path.join(root, name))
  const committed = await read<UpdateState>("state.json")
  if (
    committed.id !== state.id ||
    committed.phase !== state.phase ||
    committed.oldRuntime !== state.oldRuntime ||
    committed.newRuntime !== state.newRuntime
  )
    return
  const active = await read<UpdateControl>("control.json")
  const deployment = await read<UpdateDeployment>("deployment.json")
  if (deployment.root !== root || active.paused !== false || active.runtime !== (prepared ? state.oldRuntime : state.newRuntime)) return
  if (await exists(path.join(root, "runner.json"))) {
    const runner = await read<{runtime: string, stopped?: boolean}>("runner.json")
    if (runner.stopped || runner.runtime !== active.runtime) return
  }
  const protectedPaths = [
    state.newRuntime,
    state.oldRuntime,
    deployment.controller,
    deployment.launch.executable,
    deployment.launch.workingDirectory,
    deployment.dataRoot,
    process.execPath,
    process.cwd(),
  ]
  for (const name of ["desktop.json", "prepared-package.json", "runner.json"]) {
    if (await exists(path.join(root, name))) protectedPaths.push((await read<{ runtime: string }>(name)).runtime)
  }
  if (await exists(path.join(root, "desktop-transition.json"))) {
    const t = await read<DesktopTransition>("desktop-transition.json")
    if (!["succeeded", "failed", "rolled-back"].includes(t.phase)) return
    protectedPaths.push(t.newDeployment.controller, t.oldDeployment.controller)
  }
  const transactions = path.join(root, "transactions")
  await plain(root, transactions)
  const history = new Map<string, UpdateState>()
  const switches = new Map<string, DesktopTransition>()
  let scanned = 0
  for (const id of await readdir(transactions)) {
    // Some legacy installations contain tens of thousands of failed requests.
    // Stop at a safe boundary if a foreground launcher needs the worker lease.
    if (++scanned % 32 === 0 && await yieldToInstaller()) return
    if (!uuid.test(id)) continue
    const dir = path.join(transactions, id)
    await plain(root, dir)
    const transition = path.join(dir, "desktop-transition.json")
    if (await exists(transition)) {
      const t = await json<DesktopTransition>(transition)
      if (t.id !== id) return
      if (t.phase === "queued" && id !== state.id && t.oldDeployment.root === root && t.newDeployment.root === root &&
          managedRelease(root,t.newRuntime) && !await exists(path.join(dir,"journal.json"))) {
        // Older launchers recorded a draft before winning the publication lease.
        // The active root transaction was already checked above. Pin all draft
        // references, but allow unrelated completed switches to retire safely.
        protectedPaths.push(t.oldRuntime,t.newRuntime,t.oldDeployment.controller,t.newDeployment.controller)
        continue
      }
      if (!["succeeded", "failed", "rolled-back"].includes(t.phase)) return
      if (t.phase === "succeeded") switches.set(id, t)
      else protectedPaths.push(t.oldRuntime, t.newRuntime)
    }
    const file = path.join(dir, "journal.json")
    if (!(await exists(file))) continue
    const row = await json<UpdateState>(file)
    if (row.id !== id || !FINISHED_PHASES.has(row.phase)) return
    if (row.phase !== "succeeded") {
      if (row.phase !== "prepared") protectedPaths.push(row.oldRuntime, row.newRuntime)
      continue
    }
    if (history.has(row.newRuntime)) return
    history.set(row.newRuntime, row)
  }
  const current = history.get(active.runtime)
  if (!current || (!prepared && (current.id !== state.id || current.oldRuntime !== state.oldRuntime))) return
  protectedPaths.push(current.oldRuntime)
  const chain: UpdateState[] = []
  let cursor: UpdateState | undefined = current
  while (cursor) {
    if (chain.includes(cursor)) return
    chain.push(cursor)
    cursor = history.get(cursor.oldRuntime)
  }
  for (const row of history.values()) {
    if (!chain.includes(row)) protectedPaths.push(row.oldRuntime, row.newRuntime)
    const t = switches.get(row.id)
    if (t && (t.newRuntime !== row.newRuntime || t.oldRuntime !== row.oldRuntime)) return
  }
  if (await yieldToInstaller()) return
  // A program-only update must not enumerate, verify, or rotate existing
  // snapshot contents, even when automatic rotation was enabled previously.
  const snapshots = mode ?? (committed.reuseProfile ? { action: "packages" as const, selected: new Set<string>(), items: [], completed: false } : undefined)
  await manageSnapshots(root, chain, protectedPaths, async runtime => {
    if (!managedRelease(root, runtime)) return false
    await plain(root, runtime)
    await verifyBundle(runtime, deployment)
    return true
  }, snapshots)
  if (mode) {
    mode.completed = true
    if (mode.action !== "packages") return
  }
  const pinned = (dir: string) =>
    contains(deployment.dataRoot, dir) || protectedPaths.some((file) => contains(dir, file))
  for (const row of chain) {
    if (await yieldToInstaller()) return
    const probe = path.join(transactions, row.id, "probe")
    if ((await exists(probe)) && !pinned(probe)) {
      await plain(root, probe)
      const spec = await json<UpdateDeployment>(path.join(probe, "deployment.json"))
      if (spec.root === probe && spec.dataRoot === path.join(probe, "home", ".stillon"))
        await rm(probe, { recursive: true })
    }
    const runtime = row.oldRuntime
    if (pinned(runtime) || !managedRelease(root, runtime) || !(await exists(runtime))) continue
    await plain(root, runtime)
    const bundle = await verifyBundle(runtime, deployment)
    const t = switches.get(row.id)
    if (t && t.oldRuntime === runtime && t.newRuntime === row.newRuntime) {
      const dir = path.dirname(t.oldDeployment.controller)
      if (
        path.dirname(dir) === path.join(root, "controllers") &&
        uuid.test(path.basename(dir).replace(/^desktop-/, "")) &&
        !pinned(dir) &&
        (await exists(dir))
      ) {
        await plain(root, dir)
        if (await matchesController(dir, bundle)) await rm(dir, { recursive: true })
      }
    }
    await rm(runtime, { recursive: true })
  }
}

export async function retireSupersededPackages(root: string, state: UpdateState) {
  // An unreadable journal, edited bundle or busy file must never trigger rollback.
  try {
    await collect(root, state)
  } catch {
    console.warn("Skipped remaining package cleanup. Will retry after a successful update.")
  }
}
