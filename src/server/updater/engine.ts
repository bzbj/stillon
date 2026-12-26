import { onlinePreflight } from "../distribution/storage-preflight"
import { windowsWatchdogBlocked } from "../service/windows"
import { backupBatch } from "./backup-policy"
import { randomUUID } from "node:crypto"
import { mkdir, open, rename, stat, unlink } from "node:fs/promises"
import path from "node:path"
import { atomicJson, copySourceEntry, copyTree, exists, inside, json, manifest, sameManifest, type Manifest } from "./files"
import { appCommand, appIdle, appStatus, localFetch, pauseManagedServer, resumeManagedServer, UpdateBusyError, waitUntil } from "./control"
import { applicationFailure } from "./startup-diagnostics"
import { restartFor } from "./startup-retry"
import { createProbe, probeEnvironment } from "./probe"
import { BUNDLE_FILE, runtimeExecutable } from "../distribution/bundle"
import { desktopTransitionPending, FINISHED_PHASES, MAX_IDLE_WAIT_SECONDS, MIN_IDLE_WAIT_SECONDS, newerRelease, releaseTag, SWITCH_PHASES, UPDATE_REPOSITORY, type UpdateControl, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "./model"

export interface UpdateEffects {
  prepare: (state: UpdateState) => Promise<void>
  beforePause?: () => Promise<void>
  pause: (options?: { restoreOnFailure?: boolean; interruptWork?: boolean }) => Promise<void>
  resume: (runtime: string) => Promise<void>
  verify: (runtime: string) => Promise<void>
  /** Open the real profile only after the isolated service has been verified and stopped. */
  openVerifiedProfile?: (state: UpdateState) => Promise<void>
  /** Authenticated native check for active agent turns, terminals and mutations. */
  idle?: () => Promise<boolean>
}

export interface UpdateEngineOptions {
  /** Poll interval for a deferred upgrade; the controller polls every five seconds. */
  idlePollMs?: number
  /** Only set by a desktop transition with a reviewed, reversible data contract. */
  reuseProfile?: boolean
  /** How long one idle check session runs before yielding. */
  idleSessionMs?: number
  /** A desktop foreground can defer only before a pause has been issued. */
  deferRequested?: () => Promise<boolean>
  strictIdle?: boolean
  now?: () => number
  sleep?: (milliseconds: number) => Promise<void>
}

function isBusyFailure(error: unknown) {
  return error instanceof UpdateBusyError
    || (error instanceof Error && error.message.startsWith("Finish active agent turns"))
}

export class UpdateEngine {
  constructor(readonly deployment: UpdateDeployment, readonly effects: UpdateEffects, readonly options: UpdateEngineOptions = {}) {}
  state!: UpdateState
  get stateFile() { return path.join(this.deployment.root, "state.json") }
  get transaction() { return inside(path.join(this.deployment.root, "transactions"), this.state.id) }

  async save(phase: UpdateState["phase"], fields: Partial<UpdateState> = {}) {
    const next = { ...this.state, ...fields, phase, updatedAt: new Date().toISOString() }
    // Publish the recovery journal before changing the state observed by the
    // controller. A failed journal write must not unlock new user work.
    await atomicJson(path.join(this.transaction, "journal.json"), next)
    await atomicJson(this.stateFile, next)
    this.state = next
  }

  async restoreData() {
    if (!this.state.newMayHaveStarted || this.state.dataRestored) return
    if (this.state.reuseProfile && this.options.reuseProfile) return
    if (!this.state.backupReady) throw new Error("No verified data backup; recovery remains paused.")
    const data = this.deployment.dataRoot
    const parent = path.dirname(data)
    const backup = path.join(this.transaction, "data")
    const staged = inside(parent, `${path.basename(data)}-restore-${this.state.id}`)
    const quarantine = inside(parent, `${path.basename(data)}-after-failed-${this.state.id}`)
    if (this.state.dataExisted) {
      const expected = await json<Manifest>(path.join(this.transaction, "data-manifest.json"))
      if (!sameManifest(expected, await manifest(backup))) throw new Error("Data backup checksum mismatch.")
      if (await exists(data) && await exists(quarantine) && sameManifest(expected, await manifest(data))) {
        await this.save("rolling-back", { dataRestored: true })
        return
      }
      if (await exists(staged) && !sameManifest(expected, await manifest(staged))) {
        await rename(staged, inside(parent, `${path.basename(staged)}-incomplete-${randomUUID()}`))
      }
      if (!await exists(staged)) await copyTree(backup, staged)
    }
    if (await exists(data)) {
      // manifest rejects symlinks/junctions before any rename.
      await manifest(data)
      if (await exists(quarantine)) throw new Error("Refusing to overwrite either recovered or quarantined data.")
      await rename(data, quarantine)
    }
    if (this.state.dataExisted) await rename(staged, data)
    await this.save("rolling-back", { dataRestored: true })
  }

  async rollback(reason: string) {
    await this.save("rolling-back", { error: reason })
    await this.effects.pause()
    await this.restoreData()
    await this.effects.resume(this.state.oldRuntime)
    await this.effects.verify(this.state.oldRuntime)
    await this.save("rolled-back")
  }

  private now() {
    return this.options.now?.() ?? Date.now()
  }

  private async sleep(milliseconds: number) {
    await (this.options.sleep ?? Bun.sleep)(milliseconds)
  }

  private async deferredByUser() {
    if (!await this.options.deferRequested?.()) return false
    await this.save("failed", { deferred: true, error: "Update postponed. The previous version is still running." })
    return true
  }

  private async assertIdle() {
    if (!this.effects.idle) throw new Error("The installed updater has no authenticated idle check.")
    return await this.effects.idle()
  }

  /**
   * Polls the authenticated native idle
   * check. A user turn that starts afterwards is handled by pausing again, and a
   * session that ends while StillOn stays busy returns to the supervisor without
   * changing the application.
   */
  private async waitForIdleTurn(): Promise<boolean> {
    const seconds = this.state.idleWaitSeconds
    if (!seconds || !Number.isInteger(seconds) || seconds < MIN_IDLE_WAIT_SECONDS || seconds > MAX_IDLE_WAIT_SECONDS) {
      throw new Error("Invalid deferred idle wait.")
    }
    if (!this.effects.idle) throw new Error("The installed updater has no authenticated idle check.")
    const now = this.now()
    const startedAt = this.state.idleWaitStartedAt ?? new Date(now).toISOString()
    const deadline = this.state.idleDeadline ?? new Date(now + seconds * 1_000).toISOString()
    const deadlineMs = Date.parse(deadline)
    if (!Number.isFinite(deadlineMs)) throw new Error("Invalid deferred idle deadline.")
    if (this.state.phase !== "waiting-for-idle" || !this.state.idleDeadline) {
      await this.save("waiting-for-idle", { idleWaitSeconds: seconds, idleWaitStartedAt: startedAt, idleDeadline: deadline })
    }
    const sessionEnd = Math.min(deadlineMs, now + (this.options.idleSessionMs ?? 5 * 60_000))
    for (;;) {
      if (await this.deferredByUser()) return false
      if (this.now() >= deadlineMs) {
        const last = this.state.idleWaitError ? ` Last idle check: ${this.state.idleWaitError}` : ""
        await this.save("failed", { error: `Idle wait timed out after ${seconds} seconds; StillOn remains running and no update was started.${last}` })
        return false
      }
      try {
        if (await this.effects.idle()) {
          if (this.state.idleWaitError) await this.save("waiting-for-idle", { idleWaitError: undefined, idleReason: undefined })
          return true
        }
      } catch (error) {
        if (this.options.strictIdle && !(error instanceof UpdateBusyError)) throw error
        const message = error instanceof Error ? error.message : "Idle check failed."
        if (message !== this.state.idleWaitError) await this.save("waiting-for-idle", { idleWaitError: message,
          idleReason: error instanceof UpdateBusyError ? error.reason : undefined })
      }
      const remaining = Math.min(deadlineMs, sessionEnd) - this.now()
      if (remaining <= 0) return false
      await this.sleep(Math.min(this.options.idlePollMs ?? 5_000, remaining))
    }
  }

  private async pauseWhenIdle(): Promise<boolean> {
    const deferred = Boolean(this.state.idleWaitSeconds)
    const interruptWork = this.state.interruptWork === true && this.state.requirePrepared && !this.state.prepareOnly && !deferred
    for (;;) {
      if (deferred) {
        if (!await this.waitForIdleTurn()) return false
      } else if (!interruptWork && this.effects.idle && !await this.assertIdle()) {
        throw new UpdateBusyError()
      }
      await this.effects.beforePause?.()
      if (deferred && await this.deferredByUser()) return false
      await this.save("pausing", { idleWaitError: undefined, idleReason: undefined })
      try {
        await this.effects.pause({ restoreOnFailure: true, ...(interruptWork ? { interruptWork } : {}) })
        return true
      } catch (error) {
        // A new agent turn can start between the idle check and pause. The
        // controller restores its previous request, so keep waiting instead of
        // turning a racing user action into a rollback.
        if (deferred && isBusyFailure(error)) {
          await this.save("waiting-for-idle", { idleWaitError: error instanceof Error ? error.message : undefined,
            idleReason: error instanceof UpdateBusyError ? error.reason : undefined })
          continue
        }
        // A confirmed refusal leaves the old app live and its control restored.
        // An unacknowledged stop must still take the recovery path.
        if (error instanceof UpdateBusyError) {
          await this.save("failed", { error: error.message })
          return false
        }
        throw error
      }
    }
  }

  async execute() {
    this.state = await json<UpdateState>(this.stateFile)
    if (FINISHED_PHASES.has(this.state.phase)) return
    // Recovery has its own failure boundary: do not retry rollback in the
    // upgrade catch block or replace the original error with a recovery error.
    if (SWITCH_PHASES.has(this.state.phase)) {
      await this.recover(this.state.error ?? "An interrupted switch was recovered by StillOn.")
      return
    }
    try {
      if (this.state.phase === "waiting-for-idle") {
        if (!await this.pauseWhenIdle()) return
      } else {
        if (this.state.phase !== "queued") {
          await this.save("failed", { error: "Preparation was interrupted; the old version remains selected. Submit a new request." })
          return
        }
        await this.save("preparing")
        await this.effects.prepare(this.state)
        if (this.state.prepareOnly) { await this.save("prepared"); return }
        if (!await this.pauseWhenIdle()) return
      }
      if (this.options.reuseProfile) {
        // Persist the recovery policy before launching the candidate, including on process loss.
        await this.save("starting", { reuseProfile: true, newMayHaveStarted: true,
          isolatedActivation: this.effects.openVerifiedProfile ? true : undefined, profileAccepted: undefined })
      } else {
        await this.save("backing-up", { backupBatch: await backupBatch(this.deployment.root) })
        const dataExisted = await exists(this.deployment.dataRoot)
        if (dataExisted) {
          const files = await copyTree(this.deployment.dataRoot, path.join(this.transaction, "data"))
          await atomicJson(path.join(this.transaction, "data-manifest.json"), files)
        }
        await this.save("starting", { backupReady: true, dataExisted, newMayHaveStarted: true })
      }
      await this.effects.resume(this.state.newRuntime)
      await this.save("verifying")
      await this.effects.verify(this.state.newRuntime)
      if (this.state.isolatedActivation && this.options.reuseProfile && this.effects.openVerifiedProfile) {
        await this.save("starting", { profileAccepted: true })
        await this.effects.openVerifiedProfile(this.state)
      }
      await this.save("succeeded")
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Update failed."
      if (!SWITCH_PHASES.has(this.state.phase)) {
        await this.save("failed", { error: reason })
        return
      }
      await this.recover(reason)
    }
  }

  private async recover(reason: string) {
    try { await this.rollback(reason) } catch (failure) {
      await this.save("recovery-required", { error: reason, recoveryError: failure instanceof Error ? failure.message : "Recovery failed; retained all backups." })
      throw failure
    }
  }
}

export async function updateCommand(command: string[], cwd: string, timeout = 120_000, log?: string) {
  // Transaction directories plus Git object/customization paths can exceed
  // MAX_PATH. Scope this to our Git process, never change the user's config.
  if (process.platform === "win32" && command[0] === "git") command = ["git", "-c", "core.longpaths=true", ...command.slice(1)]
  const child = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } })
  const timer = setTimeout(() => child.kill(), timeout)
  try {
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).arrayBuffer(), new Response(child.stderr).arrayBuffer()])
    if (log) {
      const file = await open(log, "a", 0o600)
      try { await file.write(Buffer.from(stdout)); await file.write(Buffer.from(stderr)) } finally { await file.close() }
    }
    if (code !== 0) throw new Error(`${path.basename(command[0])} failed (${code}). See the local transaction log.`)
    return Buffer.from(stdout)
  } finally { clearTimeout(timer) }
}

async function verifyBuildBaseline(deployment: UpdateDeployment, runtime: string) {
  const baselines = await json<Record<string, Manifest>>(path.join(deployment.root, "build-manifests.json"))
  if (!baselines[runtime] || !sameManifest(baselines[runtime], await manifest(path.join(runtime, "dist")))) {
    throw new Error("Built files were customized or have no verified baseline. Move those changes into public/src and rebuild before updating.")
  }
}

export async function verifyRuntime(deployment: UpdateDeployment, runtime: string, timeout = 60_000, validationId?: string) {
  const version = (await json<{ version: string }>(path.join(runtime, "package.json"))).version
  const html = Buffer.from(await Bun.file(path.join(runtime, "dist/client/index.html")).arrayBuffer())
  const assets = [...html.toString().matchAll(/(?:src|href)="(\/assets\/[^"?#]+)/g)].map((match) => match[1])
  if (!assets.length) throw new Error("The prepared application has no built client assets.")
  let waiting = "application health"
  let verifiedInstance: string | undefined
  try { await waitUntil(async () => {
    const runner = await json<UpdateRunnerStatus>(path.join(deployment.root, "runner.json")).catch(() => null)
    if ((!runner || runner.stopped || runner.runtime !== runtime) && await windowsWatchdogBlocked(deployment.launch)) {
      waiting = "The Windows service paused automatic restarts. Check service.watchdog.log and retry."
      throw new Error(waiting)
    }
    if (!runner) { waiting = "controller registration"; return false }
    if (runner.runtime === runtime && runner.restart?.blocked) {
      const control = await json<UpdateControl>(path.join(deployment.root, "control.json"))
      if (restartFor(runner, control)?.blocked) { waiting = runner.error ?? "Automatic restarts paused"; throw new Error(waiting) }
    }
    try {
      const health = await appStatus(deployment)
      if (runner.error) throw new Error(runner.error)
      if (runner.stopped || runner.validationId !== validationId) { waiting = "expected application profile"; return false }
      if (!health?.ok) { waiting = await applicationFailure(deployment.root, runtime) ?? "application health"; return false }
      if (health.version !== version) { waiting = `version ${version} (received ${health.version ?? "none"})`; return false }
      if (health.updateProtocol !== 1 || health.updateInstance !== runner.instance || runner.runtime !== runtime) { waiting = "managed application identity"; return false }
      // Verify the sealed desktop bytes even when a signed interface is active.
      // The read-only recovery URL also works on older servers that ignore the query.
      const response = await localFetch(`http://127.0.0.1:${deployment.port}/?stillon-ui=builtin`)
      if (!Buffer.from(await response.arrayBuffer()).equals(html)) { waiting = "matching client HTML"; return false }
      for (const asset of new Set(assets)) {
        const expected = Buffer.from(await Bun.file(inside(path.join(runtime, "dist/client"), asset.slice(1))).arrayBuffer())
        const served = await localFetch(`http://127.0.0.1:${deployment.port}${asset}`)
        if (!served.ok || !Buffer.from(await served.arrayBuffer()).equals(expected)) { waiting = `matching client asset ${asset}`; return false }
      }
      verifiedInstance = runner.instance
      return true
    } catch (error) { waiting = error instanceof Error ? error.message : "application response"; return false }
  }, timeout, 100) } catch (error) {
    if (error instanceof Error && error.message === waiting) throw error
    throw new Error(`Timed out waiting for the managed server: ${waiting}.`)
  }
  // The isolated service already passed the full preflight. Its real-profile
  // successor still has to survive the complete stability window.
  if (!validationId) await Bun.sleep(2_000)
  const health = await appStatus(deployment)
  if (!health?.ok || health.port !== deployment.port || health.updateProtocol !== 1 || health.version !== version || !verifiedInstance || health.updateInstance !== verifiedInstance) throw new Error("New runtime stopped during the stability check.")
}

export async function prepareSource(deployment: UpdateDeployment, state: UpdateState) {
  const old = state.oldRuntime
  const runtime = state.newRuntime
  const transaction = inside(path.join(deployment.root, "transactions"), state.id)
  await mkdir(transaction, { recursive: true, mode: 0o700 })
  await verifyBuildBaseline(deployment, old)
  const before = await manifest(old, true)
  for (const name of [".stillon", ".stillon-dev", ".kanna", ".kanna-dev"]) {
    if (await exists(path.join(old, name))) throw new Error("Runtime-local user data needs manual migration.")
  }
  const oldTag = releaseTag((await json<{ version: string }>(path.join(old, "package.json"))).version)
  if (!state.prepareOnly && !newerRelease(state.targetTag, oldTag)) throw new Error("The requested release must be newer than the active version.")
  const patch = path.join(transaction, "customizations.patch")
  await updateCommand(["git", "diff", "--binary", "--no-ext-diff", "--no-textconv", `--output=${patch}`, `refs/tags/${oldTag}`, "--"], old)
  const tracked = new Set((await updateCommand(["git", "ls-files", "-z"], old)).toString().split("\0"))
  const extras = Object.keys(before).filter((name) => !tracked.has(name))
  await atomicJson(path.join(transaction, "customizations.json"), { baseTag: oldTag, extraFiles: extras })
  for (const name of extras) {
    const customRoot = path.join(transaction, "custom-files")
    await mkdir(customRoot, { recursive: true, mode: 0o700 })
    await copySourceEntry(old, customRoot, name)
  }
  await mkdir(path.dirname(runtime), { recursive: true })
  await updateCommand(["git", "clone", "--no-hardlinks", "--no-checkout", old, runtime], transaction, 300_000)
  await updateCommand(["git", "remote", "set-url", "origin", UPDATE_REPOSITORY], runtime)
  await updateCommand(["git", "fetch", "--depth=1", "origin", `refs/tags/${state.targetTag}:refs/tags/${state.targetTag}`], runtime, 300_000)
  await updateCommand(["git", "checkout", "--detach", `refs/tags/${state.targetTag}`], runtime)
  if ((await stat(patch)).size) {
    try {
      await updateCommand(["git", "apply", "--check", "--binary", patch], runtime)
      await updateCommand(["git", "apply", "--binary", patch], runtime)
    } catch { throw new Error("Local customizations conflict with this release. The saved patch needs review; the old version is unchanged.") }
  }
  const targetFiles = await manifest(runtime, true)
  for (const name of extras) {
    if (targetFiles[name] && targetFiles[name] !== before[name]) throw new Error("A custom file conflicts with a new release file.")
    if (targetFiles[name]) continue
    // Copy from the still-verified source: a saved extra link may point to a
    // tracked file absent from custom-files. The archive retains the link text.
    await copySourceEntry(old, runtime, name)
  }
  if (releaseTag((await json<{ version: string }>(path.join(runtime, "package.json"))).version) !== state.targetTag) {
    throw new Error("The release tag does not match the prepared package version.")
  }
  // Validate links after overlaying extras, before dependency/build execution.
  await manifest(runtime, true)
  const log = path.join(transaction, "build.log")
  await updateCommand([deployment.launch.executable, "install", "--frozen-lockfile"], runtime, 900_000, log)
  await updateCommand([deployment.launch.executable, "run", "build"], runtime, 900_000, log)
  // CLI/architecture preflight uses the exact Bun executable and fresh native dependencies.
  const version = (await updateCommand([deployment.launch.executable, path.join(runtime, "bin/stillon"), "--version"], runtime)).toString().trim()
  if (releaseTag(version) !== state.targetTag) throw new Error("Prepared executable version mismatch.")
  await probeRuntime(deployment, runtime, transaction)
  if (!sameManifest(before, await manifest(old, true))) throw new Error("Local customizations changed during preparation; retry without switching.")
  await verifyBuildBaseline(deployment, old)
  const baselines = await json<Record<string, Manifest>>(path.join(deployment.root, "build-manifests.json"))
  baselines[runtime] = await manifest(path.join(runtime, "dist"))
  await atomicJson(path.join(deployment.root, "build-manifests.json"), baselines)
}

export async function probeRuntime(deployment: UpdateDeployment, runtime: string, transaction: string) {
  const portReservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) })
  const port = portReservation.port!
  await portReservation.stop(true)
  const root = path.join(transaction, "probe")
  const probe = await createProbe(deployment, runtime, root, port)
  const instance = randomUUID()
  const secret = randomUUID()
  await atomicJson(path.join(root, "runner.json"), { runtime, stopped: false, instance, secret })
  const env = probeEnvironment(probe.launch.homeDirectory)
  const child = Bun.spawn([await runtimeExecutable(runtime, deployment.launch.executable), "--no-env-file", deployment.controller, "app", root, runtime, instance, secret, "1"], {
    cwd: runtime, env, stdin: "ignore", stdout: Bun.file(path.join(root, "stdout.log")), stderr: Bun.file(path.join(root, "stderr.log")),
  })
  try { await verifyRuntime(probe, runtime) } finally {
    try { await appCommand(probe, secret, "pause") } catch { child.kill() }
    await Promise.race([child.exited, Bun.sleep(5_000).then(() => child.kill())])
    await child.exited
  }
}

async function obsoletePackage(runtime: string, tag: string) {
  if (!await exists(path.join(runtime, BUNDLE_FILE))) return false
  return !newerRelease(tag, (await json<{ version: string }>(path.join(runtime, "package.json"))).version)
}

export async function enqueueUpdate(deployment: UpdateDeployment, target: string, prepareOnly = false, idleWaitSeconds?: number, requirePrepared = false, interruptWork = false) {
  if (interruptWork && (!requirePrepared || prepareOnly || idleWaitSeconds !== undefined)) throw new Error("Immediate installation requires a prepared update and no idle wait.")
  if (await desktopTransitionPending(deployment.root)) throw new Error("Wait for the desktop migration or recovery to finish.")
  const tag = releaseTag(target)
  if (prepareOnly && idleWaitSeconds !== undefined) throw new Error("A prepare-only request cannot wait for idle.")
  if (idleWaitSeconds !== undefined
    && (!Number.isInteger(idleWaitSeconds) || idleWaitSeconds < MIN_IDLE_WAIT_SECONDS || idleWaitSeconds > MAX_IDLE_WAIT_SECONDS)) {
    throw new Error(`Idle wait must be a whole number of seconds between ${MIN_IDLE_WAIT_SECONDS} and ${MAX_IDLE_WAIT_SECONDS}.`)
  }
  const setupFile = path.join(deployment.root, "setup.json")
  if (await exists(setupFile) && (await json<{ phase: string }>(setupFile)).phase !== "enabled") {
    throw new Error("First-time setup must finish successfully before requesting an upgrade. Use update status or update recover.")
  }
  const request = path.join(deployment.root, "request.json")
  // A separate exclusive request file prevents requests from overwriting worker state.
  const handle = await open(request, "wx", 0o600)
  try {
    if (await desktopTransitionPending(deployment.root)) throw new Error("Desktop installation in progress.")
    const stateFile = path.join(deployment.root, "state.json")
    const previous = await exists(stateFile) ? await json<UpdateState>(stateFile) : null
    if (previous && !FINISHED_PHASES.has(previous.phase)) throw new Error("An update or recovery is already pending.")
    const control = await json<UpdateControl>(path.join(deployment.root, "control.json"))
    if (requirePrepared && !(previous?.phase === "prepared" && previous.prepareOnly &&
        previous.targetTag === tag && previous.oldRuntime === control.runtime)) {
      throw new Error("Prepare this release before installing it.")
    }
    if (await obsoletePackage(control.runtime, tag)) throw new Error("No update needed. The active version is already this new or newer.")
    const id = randomUUID()
    const state: UpdateState = { id, targetTag: tag, prepareOnly, requirePrepared, oldRuntime: control.runtime,
      newRuntime: inside(path.join(deployment.root, "releases"), `${id}/${tag}`), phase: "queued", updatedAt: new Date().toISOString(),
      ...(interruptWork ? { interruptWork } : {}),
      ...(idleWaitSeconds === undefined ? {} : { idleWaitSeconds }) }
    await handle.writeFile(JSON.stringify(state))
    await handle.sync()
    return state
  } catch (error) {
    await handle.close()
    await unlink(request)
    throw error
  } finally { await handle.close() }
}

export async function claimRequest(deployment: UpdateDeployment) {
  const request = path.join(deployment.root, "request.json")
  if (!await exists(request)) return
  let candidate: UpdateState
  try { candidate = await json<UpdateState>(request) } catch {
    if (Date.now() - (await stat(request)).mtimeMs < 30_000) return
    await rename(request, path.join(deployment.root, `incomplete-request-${randomUUID()}.json`))
    return
  }
  const file = path.join(deployment.root, "state.json")
  if (await exists(file)) {
    const previous = await json<UpdateState>(file)
    if (previous.id === candidate.id) { await unlink(request); return }
    if (!FINISHED_PHASES.has(previous.phase)) return
  }
  // Legacy writers and a runtime switch after enqueue can both leave stale requests.
  const active = await json<UpdateControl>(path.join(deployment.root, "control.json"))
  if (active.runtime !== candidate.oldRuntime || await obsoletePackage(active.runtime, candidate.targetTag)) {
    await unlink(request)
    return
  }
  await atomicJson(file, candidate)
  await unlink(request)
}

export function realUpdateEffects(deployment: UpdateDeployment): UpdateEffects {
  return { prepare: async (state) => {
    if (await exists(path.join(state.oldRuntime, BUNDLE_FILE))) {
      const { preparePackage } = await import("../distribution/updates")
      return preparePackage(deployment, state)
    }
    return prepareSource(deployment, state)
  }, beforePause: async () => {
    // Recheck after idle waits, including a resumed journal or a racing turn.
    const runtime = (await json<UpdateControl>(path.join(deployment.root, "control.json"))).runtime
    if (await exists(path.join(runtime, BUNDLE_FILE))) await onlinePreflight(deployment)
  }, pause: (options) => pauseManagedServer(deployment, options),
    resume: (runtime) => resumeManagedServer(deployment, runtime), verify: (runtime) => verifyRuntime(deployment, runtime),
    idle: async () => {
      const runner = await json<UpdateRunnerStatus>(path.join(deployment.root, "runner.json"))
      return appIdle(deployment, runner.secret)
    } }
}
