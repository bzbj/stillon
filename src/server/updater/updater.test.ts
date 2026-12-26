import { assertAppearanceFixture, seedAppearanceFixture } from "../../../scripts/appearance-fixture"
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createManagedAppControl } from "./app-control"
import { atomicJson, copyTree, inside, json, manifest } from "./files"
import { claimRequest, enqueueUpdate, UpdateEngine, type UpdateEffects } from "./engine"
import { parseIdleWait, parseUpdateArgs } from "./cli"
import { UpdateBusyError } from "./control"
import { macosUpdaterPlist, windowsUpdaterXml } from "./native"
import { newerRelease, releaseTag, updateRoot, updateTarget, type UpdateDeployment, type UpdateState } from "./model"

const temporary: string[] = []
afterEach(async () => { for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true }) })
async function temp() { const root = await mkdtemp(path.join(os.tmpdir(), "stillon-updater-")); temporary.push(root); return root }

function deployment(root: string): UpdateDeployment {
  return { schema: 1, platform: "win32", architecture: "arm64", root, controller: path.join(root, "controller.js"),
    port: 3210, dataRoot: path.join(root, "profile", ".stillon"), launch: {
      executable: process.execPath, args: [path.join(root, "old", "bin", "stillon"), "--no-open", "--strict-port", "--port", "3210"],
      workingDirectory: path.join(root, "old"), homeDirectory: path.join(root, "profile"), pathEnvironment: "test-path",
    } }
}

describe("platform and architecture selection", () => {
  for (const platform of ["darwin", "win32"] as const) for (const arch of ["x64", "arm64"] as const) {
    test(`${platform}/${arch} retains the running Bun architecture`, () => expect(updateTarget(platform, arch)).toEqual({ platform, architecture: arch }))
  }
  test("unsupported installations stay out of the managed updater", () => {
    expect(() => updateTarget("linux", "arm64")).toThrow("source-upgrade prompt")
    expect(() => updateTarget("win32", "ia32")).toThrow("architecture")
  })
  test("native roots use user directories rather than any developer machine path", () => {
    expect(updateRoot("darwin", "/Users/example")).toBe("/Users/example/Library/Application Support/StillOn/ManagedUpdates")
    expect(updateRoot("win32", "C:\\Users\\example", "D:\\User Data")).toBe("D:\\User Data\\StillOn\\ManagedUpdates")
  })
  test("four-part hotfix releases work for requests and version ordering", () => {
    expect(releaseTag("0.4.5.1")).toBe("v0.4.5.1")
    expect(newerRelease("v0.4.5.1", "v0.4.5")).toBe(true)
    expect(newerRelease("v0.4.6", "v0.4.5.1")).toBe(true)
    expect(newerRelease("v0.4.5", "v0.4.5.1")).toBe(false)
    expect(newerRelease("v0.4.5.0", "v0.4.5")).toBe(false)
    expect(() => releaseTag("v0.4.5.01")).toThrow()
    expect(() => releaseTag("v0.4.5.1.2")).toThrow()
    expect(parseUpdateArgs(["request", "v0.4.5.1"])).toEqual({ action: "request", tag: "v0.4.5.1", prepareOnly: false })
  })
  test("tags cannot become shell or Git options", () => {
    for (const tag of ["../main", "--upload-pack=bad", "v1.0.0;echo", "v01.2.3", "v1.2.3-beta"]) expect(() => releaseTag(tag)).toThrow()
    expect(newerRelease("v1.10.0", "1.9.9")).toBe(true)
    expect(newerRelease("v1.2.3", "1.2.3")).toBe(false)
    expect(parseUpdateArgs(["request", "1.2.3", "--prepare-only"])).toEqual({ action: "request", tag: "v1.2.3", prepareOnly: true })
    expect(() => parseUpdateArgs(["setup", "--force"])).toThrow()
  })
  test("deferred requests accept only a bounded idle duration and never combine with prepare-only", () => {
    expect(parseIdleWait("5")).toBe(5)
    expect(parseIdleWait("30m")).toBe(1_800)
    expect(parseIdleWait("12h")).toBe(43_200)
    expect(() => parseIdleWait("4")).toThrow("between 5")
    expect(() => parseIdleWait("12h1m")).toThrow()
    expect(() => parseIdleWait("0")).toThrow()
    expect(parseUpdateArgs(["request", "v1.2.3", "--wait-idle", "12h"])).toEqual({
      action: "request", tag: "v1.2.3", prepareOnly: false, idleWaitSeconds: 43_200,
    })
    expect(parseUpdateArgs(["request", "--wait-idle", "30m", "1.2.3"])).toEqual({
      action: "request", tag: "v1.2.3", prepareOnly: false, idleWaitSeconds: 1_800,
    })
    expect(() => parseUpdateArgs(["request", "v1.2.3", "--wait-idle"])).toThrow("requires a duration")
    expect(() => parseUpdateArgs(["request", "v1.2.3", "--prepare-only", "--wait-idle", "30m"])).toThrow("prepare-only")
    expect(() => parseUpdateArgs(["request", "v1.2.3", "--wait-idle", "1m", "--wait-idle", "2m"])).toThrow("Duplicate")
    expect(() => parseUpdateArgs(["request", "v1.2.3", "--idle"])).toThrow()
  })
})

describe("independent native registrations", () => {
  test("Windows x64 and ARM64 both use Task Scheduler and a headless executable", () => {
    for (const architecture of ["x64", "arm64"] as const) {
      const config = deployment("C:\\Users\\example\\AppData\\Local\\StillOn\\ManagedUpdates")
      config.architecture = architecture
      config.launch.executable = "C:\\Program Files\\Bun\\bun.exe"
      config.launch.environmentFile = "C:\\Users\\example\\private'env.env"
      const xml = windowsUpdaterXml(config, "EXAMPLE\\user")
      expect(xml).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>")
      expect(xml).toContain("--headless powershell.exe")
      expect(xml).toContain("<Interval>PT1M</Interval>")
      expect(xml).toContain("<LogonType>InteractiveToken</LogonType>")
      const encoded = xml.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/)![1]
      const script = Buffer.from(encoded, "base64").toString("utf16le")
      expect(script).toContain("private''env.env")
      expect(script).toContain("'worker'")
      expect(script).not.toContain("while ($true)")
    }
  })
  test("Mac Intel and Apple Silicon use a distinct persistent LaunchAgent", () => {
    const config = deployment("/Users/example/Library/Application Support/StillOn/ManagedUpdates")
    config.platform = "darwin"
    config.launch.executable = "/Users/example/.bun/bin/bun"
    config.launch.homeDirectory = "/Users/example"
    const xml = macosUpdaterPlist(config)
    expect(xml).toContain("com.bzbj.stillon.updater")
    expect(xml).toContain("<key>StartInterval</key><integer>60</integer>")
    expect(xml).toContain("<key>RunAtLoad</key><true/>")
    expect(xml).toContain("<string>worker</string>")
    expect(xml).not.toContain("bash -c")
  })
})

describe("application shutdown authorization", () => {
  test("the public instance nonce is not a shutdown credential", () => {
    let stopped = false
    const control = createManagedAppControl({ chatStatuses: () => new Map(), instance: "public-id", secret: "private-key", busy: () => false, shutdown: async () => { stopped = true } })
    for (const token of ["", "public-id"]) {
      expect(control.handle(new Request("http://localhost/_stillon/update/pause", { method: "POST", headers: { Authorization: `Bearer ${token}` } }), "127.0.0.1")?.status).toBe(403)
    }
    expect(stopped).toBe(false)
    expect(control.paused).toBe(false)
  })
  test("active work rejects pause without interrupting it", () => {
    const control = createManagedAppControl({ chatStatuses: () => new Map(), instance: "id", secret: "key", busy: () => true, shutdown: async () => { throw new Error("must not stop") } })
    const req = new Request("http://localhost/_stillon/update/pause", { method: "POST", headers: { Authorization: "Bearer key" } })
    expect(control.handle(req, "127.0.0.1")?.status).toBe(409)
    expect(control.paused).toBe(false)
  })
  test("manual pause rechecks every conversation after preflight and ignores non-spinning work", () => {
    const statuses = new Map<string, import("../../shared/types").StillOnStatus>()
    const control = createManagedAppControl({ instance: "id", secret: "key", chatStatuses: () => statuses,
      busy: () => ["terminal", "pending-operation", "draining-stream"], shutdown: async () => {} })
    const send = (command: string) => control.handle(new Request("http://localhost/_stillon/update/" + command, {
      method: "POST", headers: { Authorization: "Bearer key", "x-stillon-interrupt-work": "1" },
    }), "127.0.0.1")!
    for (const status of ["idle", "failed", "waiting_for_user", "stop_failed"] as const) statuses.set(status, status)
    expect(send("check").status).toBe(200)
    for (const status of ["starting", "running", "stopping"] as const) {
      statuses.set("other-workspace", status)
      expect(send("pause").status).toBe(409)
      expect(send("check").status).toBe(409)
      expect(control.paused).toBe(false)
    }
    statuses.delete("other-workspace")
    expect(send("pause").status).toBe(200)
  })
  test("only an authenticated immediate upgrade interrupts background work, never maintenance", async () => {
    let maintenance = true
    let interrupted = false
    const control = createManagedAppControl({ chatStatuses: () => new Map(), instance: "id", secret: "key", busy: () => true,
      maintenanceBusy: () => maintenance, shutdown: async immediate => { interrupted = immediate } })
    const send = (command: string, key = "key") => control.handle(new Request("http://localhost/_stillon/update/" + command, {
      method: "POST", headers: { Authorization: "Bearer " + key, "x-stillon-interrupt-work": "1" },
    }), "127.0.0.1")?.status
    expect(send("pause", "wrong")).toBe(403)
    expect(send("pause")).toBe(409)
    maintenance = false
    expect(send("check")).toBe(200)
    expect(control.paused).toBe(false)
    expect(send("pause")).toBe(200)
    expect(control.paused).toBe(true)
    await Bun.sleep(10)
    expect(interrupted).toBe(true)
  })
  test("verification blocks new work until authenticated resume", () => {
    let resumed = 0
    const control = createManagedAppControl({ chatStatuses: () => new Map(), instance: "id", secret: "key", verifying: true,
      onResume: () => { resumed++ }, busy: () => false, shutdown: async () => {} })
    expect(control.paused).toBe(true)
    const req = new Request("http://localhost/_stillon/update/resume", { method: "POST", headers: { Authorization: "Bearer key" } })
    expect(control.handle(req, "10.0.0.1")?.status).toBe(403)
    expect(resumed).toBe(0)
    expect(control.handle(req, "127.0.0.1")?.status).toBe(200)
    expect(control.handle(req, "127.0.0.1")?.status).toBe(200)
    expect(resumed).toBe(1)
    expect(control.paused).toBe(false)
    expect(control.handle(new Request("http://localhost/_stillon/update/pause", { method: "POST", headers: req.headers }), "127.0.0.1")?.status).toBe(200)
    expect(control.handle(req, "127.0.0.1")?.status).toBe(409)
    expect(control.paused).toBe(true)
  })
  test("unmanaged servers do not expose updater controls", () => {
    const control = createManagedAppControl({ chatStatuses: () => new Map(), busy: () => false, shutdown: async () => {} })
    expect(control.instance).toBeUndefined()
    expect(control.handle(new Request("http://localhost/_stillon/update/pause", { method: "POST" }), "127.0.0.1")?.status).toBe(403)
  })
})

async function fixture(idleWaitSeconds?: number) {
  const root = await temp()
  const config = deployment(root)
  await mkdir(config.dataRoot, { recursive: true })
  await writeFile(path.join(config.dataRoot, "history.json"), "original")
  await atomicJson(path.join(root, "control.json"), { runtime: config.launch.workingDirectory, paused: false })
  const state = await enqueueUpdate(config, "v0.2.16", false, idleWaitSeconds)
  await claimRequest(config)
  const calls: string[] = []
  const effects: UpdateEffects = {
    prepare: async () => { calls.push("prepare") },
    pause: async () => { calls.push("pause") },
    resume: async (runtime) => {
      calls.push(runtime === state.oldRuntime ? "old" : "new")
      if (runtime === state.newRuntime) {
        await writeFile(path.join(config.dataRoot, "history.json"), "migrated")
        await writeFile(path.join(config.dataRoot, "new-schema.json"), "new")
      }
    },
    verify: async () => { calls.push("verify") },
    idle: async () => true,
  }
  return { root, config, state, effects, calls, engine: new UpdateEngine(config, effects) }
}

describe("durable update and recovery", () => {
  test("immediate confirmation skips idle checks but runs preflight and verifies the switch", async () => {
    const f = await fixture()
    await atomicJson(path.join(f.root, "state.json"), { ...f.state, requirePrepared: true, interruptWork: true })
    f.effects.idle = async () => { throw Error("unexpected idle check") }
    f.effects.beforePause = async () => { f.calls.push("preflight") }
    f.effects.pause = async options => { if (options?.interruptWork) f.calls.push("interrupt") }
    await f.engine.execute()
    expect(f.calls).toEqual(["prepare", "preflight", "interrupt", "new", "verify"])
    expect(f.engine.state.phase).toBe("succeeded")
  })

  test("space lost during the idle wait fails before shutdown or profile mutation", async () => {
    const f = await fixture(60)
    f.effects.beforePause = async () => { throw Error("Not enough recovery space") }
    await f.engine.execute()
    expect(f.engine.state).toMatchObject({ phase: "failed", error: "Not enough recovery space" })
    expect(f.calls).toEqual(["prepare"])
    expect(await readFile(path.join(f.config.dataRoot, "history.json"), "utf8")).toBe("original")
  })

  test("themes, skins and UI settings survive a successful update and failed-version rollback", async () => {
    for (const fail of [false, true]) {
      const f = await fixture()
      const theme = path.join(f.config.dataRoot, "customizations", "themes", "personal", "theme.json")
      const skin = path.join(f.config.dataRoot, "customizations", "skins", "personal", "custom.css")
      const settings = path.join(f.config.dataRoot, "data", "settings.json")
      for (const file of [theme, skin, settings]) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, "user-owned-original") }
      const resume = f.effects.resume
      f.effects.resume = async (runtime) => {
        await resume(runtime)
        if (fail && runtime === f.state.newRuntime) await writeFile(theme, "failed-migration")
      }
      if (fail) f.effects.verify = async (runtime) => { if (runtime === f.state.newRuntime) throw new Error("failed") }
      await f.engine.execute()
      expect(f.engine.state.phase).toBe(fail ? "rolled-back" : "succeeded")
      for (const file of [theme, skin, settings]) expect(await readFile(file, "utf8")).toBe("user-owned-original")
    }
  })
  test("appearance API settings, background and portable skin survive update and rollback", async () => {
    for (const fail of [false, true]) {
      const f = await fixture()
      const personal = await seedAppearanceFixture(f.config.dataRoot)
      const originals = await Promise.all([personal.settingsPath, personal.assetPath, personal.skinPath].map((file) => readFile(file)))
      const resume = f.effects.resume
      f.effects.resume = async (runtime) => {
        await resume(runtime)
        if (fail && runtime === f.state.newRuntime) {
          for (const file of [personal.settingsPath, personal.assetPath, personal.skinPath]) await writeFile(file, "failed-version-migration")
        }
      }
      if (fail) f.effects.verify = async (runtime) => { if (runtime === f.state.newRuntime) throw new Error("candidate failed") }
      await f.engine.execute()
      expect(f.engine.state.phase).toBe(fail ? "rolled-back" : "succeeded")
      const restored = await Promise.all([personal.settingsPath, personal.assetPath, personal.skinPath].map((file) => readFile(file)))
      expect(restored).toEqual(originals)
      await assertAppearanceFixture(f.config.dataRoot)
    }
  })
  test("data backup is complete before starting new code", async () => {
    const f = await fixture()
    const resume = f.effects.resume
    f.effects.resume = async (runtime) => {
      expect(await readFile(path.join(f.root, "transactions", f.state.id, "data", "history.json"), "utf8")).toBe("original")
      expect((await json<UpdateState>(path.join(f.root, "state.json"))).newMayHaveStarted).toBe(true)
      await resume(runtime)
    }
    await f.engine.execute()
    expect(f.engine.state.phase).toBe("succeeded")
    expect(f.calls).toEqual(["prepare", "pause", "new", "verify"])
  })
  test("failed preparation leaves the application and data alone", async () => {
    const f = await fixture()
    f.effects.prepare = async () => { throw new Error("customization conflict") }
    await f.engine.execute()
    expect(f.engine.state.phase).toBe("failed")
    expect(f.calls).toEqual([])
    expect(await readFile(path.join(f.config.dataRoot, "history.json"), "utf8")).toBe("original")
  })
  test("deferred upgrade waits for authenticated idle and resumes on the next worker", async () => {
    const f = await fixture(43_200)
    f.effects.idle = async () => false
    await new UpdateEngine(f.config, f.effects, { idleSessionMs: 0 }).execute()
    const waiting = await json<UpdateState>(path.join(f.root, "state.json"))
    expect(waiting.phase).toBe("waiting-for-idle")
    expect(waiting.idleWaitSeconds).toBe(43_200)
    expect(waiting.idleDeadline).toBeString()
    expect(waiting.idleWaitStartedAt).toBeString()
    expect(f.calls).toEqual(["prepare"])
    expect(await readFile(path.join(f.config.dataRoot, "history.json"), "utf8")).toBe("original")

    f.effects.idle = async () => true
    const resumed = new UpdateEngine(f.config, f.effects)
    await resumed.execute()
    expect(resumed.state.phase).toBe("succeeded")
    expect(f.calls).toEqual(["prepare", "pause", "new", "verify"])
  })
  test("deferred idle timeout leaves StillOn running without a backup or switch", async () => {
    const f = await fixture(5)
    f.effects.idle = async () => false
    let clock = 0
    // Cross the five-second deadline before the first check without sleeping.
    const now = () => { clock += 10_000; return clock }
    const engine = new UpdateEngine(f.config, f.effects, { now, idleSessionMs: 60_000 })
    await engine.execute()
    expect(engine.state.phase).toBe("failed")
    expect(engine.state.error).toContain("Idle wait timed out after 5 seconds")
    expect(engine.state.error).toContain("StillOn remains running")
    expect(f.calls).toEqual(["prepare"])
    expect(await readFile(path.join(f.config.dataRoot, "history.json"), "utf8")).toBe("original")
    expect(await Bun.file(path.join(f.config.dataRoot, "new-schema.json")).exists()).toBe(false)
  })
  test("a user turn racing the pause keeps the deferred request waiting instead of rolling back", async () => {
    const f = await fixture(60)
    f.effects.idle = async () => true
    let pauses = 0
    f.effects.pause = async () => {
      f.calls.push("pause")
      pauses++
      if (pauses === 1) throw new UpdateBusyError()
    }
    await f.engine.execute()
    expect(f.engine.state.phase).toBe("succeeded")
    expect(pauses).toBe(2)
    expect(f.calls).toEqual(["prepare", "pause", "pause", "new", "verify"])
  })
  test("About installs only the exact prepared release under the exclusive request lock", async () => {
    const f = await fixture()
    await atomicJson(path.join(f.root, "state.json"), { ...f.state, phase: "prepared", prepareOnly: true })
    await expect(enqueueUpdate(f.config, "v0.2.17", false, 43_200, true)).rejects.toThrow("Prepare this release")
    const request = await enqueueUpdate(f.config, f.state.targetTag, false, 43_200, true)
    expect(request.idleWaitSeconds).toBe(43_200)
    expect(request.prepareOnly).toBe(false)
  })
  test("deferred options are validated before a request is written", async () => {
    const f = await fixture()
    await expect(enqueueUpdate(f.config, "v0.2.17", true, 300)).rejects.toThrow("prepare-only")
    await expect(enqueueUpdate(f.config, "v0.2.17", false, 4)).rejects.toThrow("between 5")
    await expect(enqueueUpdate(f.config, "v0.2.17", false, 43_201)).rejects.toThrow("between 5")
  })
  test("failed new runtime restores old history and preserves migrated data", async () => {
    const f = await fixture()
    f.effects.verify = async (runtime) => { if (runtime === f.state.newRuntime) throw new Error("new app failed") }
    await f.engine.execute()
    expect(f.engine.state.phase).toBe("rolled-back")
    expect(await readFile(path.join(f.config.dataRoot, "history.json"), "utf8")).toBe("original")
    expect(await Bun.file(path.join(f.config.dataRoot, "new-schema.json")).exists()).toBe(false)
    expect(await readFile(path.join(path.dirname(f.config.dataRoot), `.stillon-after-failed-${f.state.id}`, "history.json"), "utf8")).toBe("migrated")
  })
  test("failed rollback and a later recovery retain the original update failure", async () => {
    const f = await fixture()
    f.effects.verify = async (runtime) => {
      throw new Error(runtime === f.state.newRuntime ? "candidate EADDRINUSE" : "old runtime health timed out")
    }
    await expect(f.engine.execute()).rejects.toThrow("old runtime health timed out")
    expect(f.engine.state.phase).toBe("recovery-required")
    expect(f.engine.state.error).toBe("candidate EADDRINUSE")
    expect(f.engine.state.recoveryError).toBe("old runtime health timed out")
    // A fresh worker must not replace the candidate error if recovery fails again.
    let retries = 0
    f.effects.verify = async () => { retries++; throw new Error("recovery retry failed") }
    await expect(new UpdateEngine(f.config, f.effects).execute()).rejects.toThrow("recovery retry failed")
    const pending = await json<UpdateState>(path.join(f.root, "state.json"))
    expect(pending.error).toBe("candidate EADDRINUSE")
    expect(pending.recoveryError).toBe("recovery retry failed")
    expect(retries).toBe(1)
    f.effects.verify = async () => {}
    await new UpdateEngine(f.config, f.effects).execute()
    const recovered = await json<UpdateState>(path.join(f.root, "state.json"))
    expect(recovered.phase).toBe("rolled-back")
    expect(recovered.error).toBe("candidate EADDRINUSE")
  })
  test("new worker recovers a persisted interruption before backup", async () => {
    const f = await fixture()
    await atomicJson(path.join(f.root, "state.json"), { ...f.state, phase: "pausing" })
    await new UpdateEngine(f.config, f.effects).execute()
    expect((await json<UpdateState>(path.join(f.root, "state.json"))).phase).toBe("rolled-back")
    expect(f.calls).toEqual(["pause", "old", "verify"])
  })
  test("interrupted preparation is not retried over a partially built tree", async () => {
    const f = await fixture()
    await atomicJson(path.join(f.root, "state.json"), { ...f.state, phase: "preparing" })
    await f.engine.execute()
    expect(f.engine.state.phase).toBe("failed")
    expect(f.calls).toEqual([])
  })
  test("a corrupt backup leaves recovery pending and never launches old code on migrated data", async () => {
    const f = await fixture()
    const data = path.join(f.root, "transactions", f.state.id, "data")
    const backup = await copyTree(f.config.dataRoot, data)
    await atomicJson(path.join(f.root, "transactions", f.state.id, "data-manifest.json"), backup)
    await writeFile(path.join(data, "history.json"), "corrupt")
    await atomicJson(path.join(f.root, "state.json"), { ...f.state, phase: "starting", backupReady: true, dataExisted: true, newMayHaveStarted: true })
    await expect(f.engine.execute()).rejects.toThrow("checksum")
    expect(f.engine.state.phase).toBe("recovery-required")
    expect(f.calls).not.toContain("old")
  })
  test("request claiming is idempotent across a crash between journal and unlink", async () => {
    const f = await fixture()
    await atomicJson(path.join(f.root, "request.json"), f.state)
    await claimRequest(f.config)
    expect(await Bun.file(path.join(f.root, "request.json")).exists()).toBe(false)
    expect((await json<UpdateState>(path.join(f.root, "state.json"))).id).toBe(f.state.id)
    await expect(enqueueUpdate(f.config, "v0.2.17")).rejects.toThrow("already pending")
  })
  test("paths and backup destinations cannot overwrite existing data", async () => {
    const f = await fixture()
    expect(() => inside(f.root, "../escape")).toThrow()
    await expect(copyTree(f.config.dataRoot, f.config.dataRoot)).rejects.toThrow("overwrite")
    expect(Object.keys(await manifest(f.config.dataRoot))).toEqual(["history.json"])
  })
  test("rollback preserves empty data directories", async () => {
    const f = await fixture()
    await mkdir(path.join(f.config.dataRoot, "attachments", "empty"), { recursive: true })
    f.effects.verify = async (runtime) => { if (runtime === f.state.newRuntime) throw new Error("new app failed") }
    await f.engine.execute()
    expect(f.engine.state.phase).toBe("rolled-back")
    expect((await manifest(f.config.dataRoot))["attachments/empty/"]).toBe("directory")
  })
  test("custom assets named dist inside public are retained as source files", async () => {
    const root = await temp()
    await mkdir(path.join(root, "public", "dist"), { recursive: true })
    await writeFile(path.join(root, "public", "dist", "custom.png"), Buffer.from([0, 1, 2, 255]))
    expect(Object.keys(await manifest(root, true))).toEqual(["public/dist/custom.png"])
  })
})

test("obsolete package requests cannot replace a successful result, including legacy writers", async () => {
  const root = await temp()
  const config = deployment(root)
  const runtime = config.launch.workingDirectory
  await mkdir(runtime)
  await atomicJson(path.join(root, "control.json"), { runtime })
  await atomicJson(path.join(runtime, (await import("../distribution/bundle")).BUNDLE_FILE), {})
  await atomicJson(path.join(runtime, "package.json"), { version: "0.8.4" })
  const state = { phase: "succeeded", targetTag: "v0.8.4", id: "previous" }
  await atomicJson(path.join(root, "state.json"), state)
  for (let i = 0; i < 100; i++) {
    await expect(enqueueUpdate(config, i % 2 ? "v0.7.9" : "0.8.4")).rejects.toThrow("No update needed")
  }
  await enqueueUpdate(config, "0.8.5")
  await atomicJson(path.join(runtime, "package.json"), { version: "0.8.5" })
  await claimRequest(config)
  expect(await json<typeof state>(path.join(root, "state.json"))).toEqual(state)
  for (const file of ["request.json", "transactions"]) {
    await expect(readFile(path.join(root, file))).rejects.toMatchObject({ code: "ENOENT" })
  }
})

test("desktop confirmations share a durable request and old versions return the running status", async () => {
  const { APP_VERSION } = await import("../../shared/branding")
  const { createManagedUpdateApi } = await import("./api")
  const { BUNDLE_FILE } = await import("../distribution/bundle")
  const root = await temp()
  const config = deployment(root)
  const runtime = config.launch.workingDirectory
  await mkdir(runtime)
  await atomicJson(path.join(runtime, BUNDLE_FILE), {})
  await atomicJson(path.join(runtime, "package.json"), { version: APP_VERSION })
  await atomicJson(path.join(root, "deployment.json"), config)
  await atomicJson(path.join(root, "control.json"), { runtime })
  await writeFile(config.controller, "idleWaitStartedAt waiting-for-idle")
  let wakes = 0
  const makeApi = () => createManagedUpdateApi(runtime, root, async () => { wakes++ }, async () => "v99.0.0")
  const api = makeApi()
  for (const tag of ["0.0.1", APP_VERSION]) {
    // The running app can be a Beta, but a managed request must target a stable release.
    if (tag.includes("-beta.")) await expect(api.request(tag, false)).rejects.toThrow("stable")
    else expect(await api.request(tag, false)).toMatchObject({ runningVersion: APP_VERSION, enabled: true })
  }
  expect(wakes).toBe(0)
  await expect(api.request("99.0.0-beta.1", true)).rejects.toThrow("stable")
  await expect(api.request("99.0.0")).rejects.toThrow("explicitly confirm")
  await expect(api.request("99.0.0", false)).rejects.toThrow("Prepare this release")
  expect((await api.read()).autoDownload).toBe(true)
  await api.setAutoDownload!(false)
  expect((await makeApi().read(true)).autoDownload).toBe(false)
  expect(wakes).toBe(0)
  await api.setAutoDownload!(true)
  const auto = await makeApi().read(true)
  expect(auto.prepareOnly).toBe(true)
  await claimRequest(config)
  const queued = await json<UpdateState>(path.join(root, "state.json"))
  expect(queued.idleWaitSeconds).toBeUndefined()
  await atomicJson(path.join(root, "state.json"), { ...queued, phase: "failed" })
  expect((await api.read(true)).phase).toBe("failed")
  expect(wakes).toBe(1)
  await api.setAutoDownload!(false)
  await api.request("99.0.0", true)
  await claimRequest(config)
  const manual = await json<UpdateState>(path.join(root, "state.json"))
  await atomicJson(path.join(root, "state.json"), { ...manual, phase: "prepared" })
  await expect(api.request("99.0.1", false)).rejects.toThrow("Prepare this release")
  await atomicJson(path.join(root, "deployment.json"), { ...config, launch: { ...config.launch, args: [] } })
  expect((await api.read(true)).deferredInstall).toBe(false)
  await expect(api.request("99.0.0", false)).rejects.toThrow("cannot restart silently")
  expect((await api.read()).phase).toBe("prepared")
  await atomicJson(path.join(root, "deployment.json"), config)
  const results = await Promise.all([api.request("99.0.0", false), api.request("v99.0.0", false)])
  expect(results[0]).toEqual(results[1])
  expect(await api.request("v99.0.0", false)).toMatchObject({ targetTag: "v99.0.0", phase: "queued", busy: true })
  await claimRequest(config)
  const state = await json<UpdateState>(path.join(root, "state.json"))
  expect(state.idleWaitSeconds).toBe(43200)
  await atomicJson(path.join(root, "state.json"), { ...state, phase: "waiting-for-idle" })
  expect((await api.request("99.0.0", false)).phase).toBe("waiting-for-idle")
  await expect(api.request("99.0.1", false)).rejects.toThrow("already pending")
  expect(wakes).toBe(3)
  await atomicJson(path.join(root, "state.json"), { ...manual, phase: "prepared" })
  await expect(api.request("99.0.0", false, true)).rejects.toThrow("unavailable")
  await atomicJson(path.join(root, "runner.json"), { supportsInterrupt: true })
  expect((await api.read()).immediateInstall).toBe(true)
  await expect(api.request("99.0.0", true, true)).rejects.toThrow("unavailable")
  await api.request("99.0.0", false, true)
  await claimRequest(config)
  const immediate = await json<UpdateState>(path.join(root, "state.json"))
  expect(immediate.interruptWork).toBe(true)
  expect(immediate.idleWaitSeconds).toBeUndefined()
})

test("compatible desktop retries roll back the program without moving the profile", async () => {
  for (const fail of [false, true]) {
    const f = await fixture()
    const history = path.join(f.config.dataRoot, "history.json")
    const engine = new UpdateEngine(f.config, { ...f.effects,
      async resume(runtime) {
        f.calls.push(runtime === f.state.oldRuntime ? "old" : "new")
        if (runtime === f.state.newRuntime) await writeFile(history, "compatible write")
      },
      async verify(runtime) {
        if (fail && runtime === f.state.newRuntime) throw new Error("rejected")
      },
    }, { reuseProfile: true })
    await engine.execute()
    expect(engine.state.phase).toBe(fail ? "rolled-back" : "succeeded")
    expect(engine.state.reuseProfile).toBe(true)
    expect(engine.state.backupReady).toBeUndefined()
    expect(await Bun.file(path.join(engine.transaction, "data-manifest.json")).exists()).toBe(false)
    expect(await readFile(history, "utf8")).toBe("compatible write")
    expect(f.calls.includes("old")).toBe(fail)
  }
})

test("compatible interrupted switches require a matching recovery policy", async () => {
  const f = await fixture()
  await atomicJson(path.join(f.root, "state.json"), { ...f.state, phase: "starting", reuseProfile: true, newMayHaveStarted: true })
  const engine = new UpdateEngine(f.config, f.effects, { reuseProfile: true })
  await engine.execute()
  expect(engine.state.phase).toBe("rolled-back")
  expect(f.calls).toContain("old")
  f.engine.state = engine.state
  await expect(f.engine.restoreData()).rejects.toThrow("No verified data backup")
})

test("an acknowledged busy refusal before the first stop never attempts rollback or a second pause", async () => {
  const f = await fixture()
  f.effects.pause = async () => { f.calls.push("pause"); throw new UpdateBusyError("new conversation") }
  await f.engine.execute()
  expect(f.calls).toEqual(["prepare", "pause"])
  expect(f.engine.state.phase).toBe("failed")
  expect(f.engine.state.error).toBe("new conversation")
  expect(f.engine.state.newMayHaveStarted).toBeUndefined()
  expect(await Bun.file(path.join(f.engine.transaction,"data-manifest.json")).exists()).toBe(false)
  expect(await readFile(path.join(f.config.dataRoot,"history.json"),"utf8")).toBe("original")
})

test("an ambiguous pause error must still recover the previous service", async () => {
  const f = await fixture()
  f.effects.pause = async options => {
    f.calls.push("pause")
    if (options?.restoreOnFailure) throw new Error("lost pause acknowledgement")
  }
  await f.engine.execute()
  expect(f.engine.state.phase).toBe("rolled-back")
  expect(f.calls).toEqual(["prepare","pause","pause","old","verify"])
})

test("a reversible upgrade admits the real profile only after isolated validation and rolls back only code", async () => {
  for (const fault of ["candidate", "profile", "none"]) {
    const f = await fixture()
    const history = path.join(f.config.dataRoot, "history.json")
    const engine = new UpdateEngine(f.config, { ...f.effects,
      async resume(runtime) { f.calls.push(runtime === f.state.oldRuntime ? "old" : "isolated") },
      async verify(runtime) {
        if (runtime !== f.state.newRuntime) return
        f.calls.push("verify")
        expect(await readFile(history, "utf8")).toBe("original")
        if (fault === "candidate") throw new Error("candidate rejected")
      },
      async openVerifiedProfile(state) {
        const journal = await json<UpdateState>(path.join(f.root, "transactions", state.id, "journal.json"))
        expect(journal.profileAccepted).toBe(true)
        expect(journal.phase).toBe("starting")
        f.calls.push("real")
        await writeFile(history, "compatible write")
        if (fault === "profile") throw new Error("profile startup rejected")
      },
    }, { reuseProfile: true })
    await engine.execute()
    expect(engine.state.phase).toBe(fault === "none" ? "succeeded" : "rolled-back")
    expect(f.calls.includes("real")).toBe(fault !== "candidate")
    expect(f.calls.includes("old")).toBe(fault !== "none")
    expect(await readFile(history, "utf8")).toBe(fault === "candidate" ? "original" : "compatible write")
    expect(await Bun.file(path.join(engine.transaction, "data-manifest.json")).exists()).toBe(false)
    expect(engine.state.backupReady).toBeUndefined()
  }
})

test("install later before or during the final recheck leaves the current app running", async () => {
  for (const duringCheck of [false, true]) {
    const f = await fixture(600)
    let defer = !duringCheck
    f.effects.beforePause = async () => { defer = true }
    const engine = new UpdateEngine(f.config, f.effects, { deferRequested: async () => defer })
    await engine.execute()
    expect(f.calls).toEqual(["prepare"])
    expect(engine.state).toMatchObject({ phase: "failed", deferred: true })
    expect(engine.state.backupReady).toBeUndefined()
  }
})

test("a desktop idle wait accepts a busy reply but stops on unexpected authentication failures", async () => {
  const f = await fixture(600)
  let checks = 0
  f.effects.idle = async () => {
    if (++checks === 1) throw new UpdateBusyError("conversation")
    throw new Error("different service")
  }
  const engine = new UpdateEngine(f.config, f.effects, { strictIdle: true, idlePollMs: 1 })
  await engine.execute()
  expect(checks).toBe(2)
  expect(engine.state).toMatchObject({ phase: "failed", error: "different service" })
  expect(f.calls).toEqual(["prepare"])
}, 2000)
