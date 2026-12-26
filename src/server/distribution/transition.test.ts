import { PROFILE_CONTRACT, PROFILE_CONTRACT_FILE } from "./profile-contract"
import { reusableController } from "./controller-reuse"
import { generateLaunchAgentPlist, getMacosServicePaths } from "../service/macos"
import { macosUpdaterPlist } from "../updater/native"
import { agentExecutable, installAgentHelper, runtimeAgentBundle } from "../service/macos-agent"
import { afterEach, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { chmod, copyFile, link, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { BUNDLE_FILE, artifactName, bundleFiles, bunRelativePath, sha256, verifyBundle, type RuntimeBundle } from "./bundle"
import { macServiceProxy, TRANSITION_WORKER, compatibleProfile, executeDesktopTransition, requestDesktopTransition, TRANSITION_FILE, type DesktopTransition, type TransitionNativeEffects } from "./transition"
import { appStatus, pauseManagedServer, waitUntil } from "../updater/control"
import { UpdateEngine, realUpdateEffects, enqueueUpdate } from "../updater/engine"
import { worker, withWorkerLease } from "../updater/entry"
import { atomicJson, exists, json, manifest } from "../updater/files"
import { updateTarget, type UpdateDeployment, type UpdateState } from "../updater/model"
import { preparePackage } from "./updates"
import { createManagedUpdateApi } from "../updater/api"

const desktopTest = process.platform === "darwin" || process.platform === "win32" ? test : test.skip
const entry = path.resolve(import.meta.dir, "../updater/entry.ts")
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

async function writeRuntime(root: string, version: string, packaged: boolean) {
  for (const name of ["bin", "src/server", "runtime", "dist/client/assets", "dist/export-viewer"]) await mkdir(path.join(root, name), { recursive: true })
  await writeFile(path.join(root, "package.json"), JSON.stringify({ type: "module", version }))
  await writeFile(path.join(root, "src/server/cli.ts"), "export {}")
  await writeFile(path.join(root, "dist/client/index.html"), '<script src="/assets/fixture.js"></script>')
  await writeFile(path.join(root, "dist/client/assets/fixture.js"), version)
  await writeFile(path.join(root, "dist/export-viewer/index.html"), "fixture")
  await writeFile(path.join(root, "runtime/controller.js"), "import {controllerMain} from " + JSON.stringify(pathToFileURL(entry).href) + "; await controllerMain();")
  await writeFile(path.join(root, "bin/stillon"), `
import path from 'node:path';
const root=path.resolve(import.meta.dir,'..');
const {version}=await Bun.file(path.join(root,'package.json')).json();
const port=Number(process.argv[process.argv.indexOf('--port')+1]);
const busy=path.join(process.env.HOME,'.stillon','busy-fixture');
const server=Bun.serve({hostname:'127.0.0.1',port,async fetch(req){
 const url=new URL(req.url);
 if(url.pathname==='/health')return Response.json({ok:true,version,port,updateProtocol:1,updateInstance:process.env.STILLON_UPDATE_INSTANCE});
 if(url.pathname.startsWith('/_stillon/update/')){
  if(req.headers.get('authorization')!=='Bearer '+process.env.STILLON_UPDATE_SECRET)return new Response(null,{status:403});
  if((url.pathname.endsWith('/check')||url.pathname.endsWith('/pause'))&&await Bun.file(busy+'.chat').exists())return Response.json({reasons:['active-conversation']},{status:409});
  if((url.pathname.endsWith('/check')||url.pathname.endsWith('/pause'))&&req.headers.get('x-stillon-interrupt-work')!=='1'&&await Bun.file(busy).exists())return new Response(null,{status:409});
  if(url.pathname.endsWith('/pause'))setTimeout(()=>server.stop(true),10);
  return new Response('ok');
 }
 const file=path.join(root,'dist/client',url.pathname==='/'?'index.html':url.pathname);
 return new Response(Bun.file(file));
}});
`)
  if (packaged) {
    await link(process.execPath, path.join(root, bunRelativePath(process.platform))).catch(() => copyFile(process.execPath, path.join(root, bunRelativePath(process.platform))))
    const bundle: RuntimeBundle = { schema: 1, version, buildId: "fixture-" + version, revision: "a".repeat(40),
      ...updateTarget(), bunVersion: Bun.version, minimumUpdaterProtocol: 1, files: await bundleFiles(root) }
    await atomicJson(path.join(root, BUNDLE_FILE), bundle)
  }
}

async function fixture(programOnly = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-migration-test-"))
  const oldRuntime = path.join(root, "source")
  const newRuntime = path.join(root, "releases/installer")
  await writeRuntime(oldRuntime, "1.0.0", programOnly)
  await writeRuntime(newRuntime, "1.0.1", true)
  const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) })
  const port = reserve.port!; await reserve.stop(true)
  const home = path.join(root, "home")
  const dataRoot = path.join(home, ".stillon")
  await mkdir(dataRoot, { recursive: true })
  await writeFile(path.join(dataRoot, "history.json"), "original chat history")
  await writeFile(path.join(dataRoot, "settings.json"), "personal theme and settings")
  const environmentFile = path.join(root, "service.env")
  await writeFile(environmentFile, "MIGRATION_FIXTURE_VALUE=retained\n")
  const oldDeployment: UpdateDeployment = { schema: 1, ...updateTarget(), root, controller: entry, port, dataRoot,
    launch: { executable: process.execPath, workingDirectory: oldRuntime, homeDirectory: home, environmentFile,
      pathEnvironment: process.platform === "win32" ? process.env.PATH ?? "" : "/usr/bin:/bin", args: [path.join(oldRuntime, "bin/stillon"), "--port", String(port), "--strict-port", "--no-open"] } }
  const newDeployment: UpdateDeployment = { ...oldDeployment, controller: path.join(newRuntime, "runtime/controller.js"),
    launch: { ...oldDeployment.launch, executable: path.join(newRuntime, bunRelativePath(process.platform)), workingDirectory: newRuntime,
      args: oldDeployment.launch.args.map(arg => arg === path.join(oldRuntime, "bin/stillon") ? path.join(newRuntime, "bin/stillon") : arg) } }
  const t: DesktopTransition = { schema: 1, id: "fixture-migration", phase: "queued", oldRuntime, newRuntime, oldDeployment, newDeployment,
    app: { file: "fixture", bytes: "" }, updater: { file: "fixture", bytes: "" }, metadata: { "desktop.json": null, "desktop-receipt.json": null },
    sourceManifest: await manifest(oldRuntime, true), environmentHash: sha256(await Bun.file(environmentFile).bytes()), updatedAt: new Date().toISOString() }
  if (programOnly) {
    for (const dir of [oldRuntime, newRuntime]) {
      for (const file of ["src/server/event-store.ts", "src/server/app-settings.ts", "src/server/schedule-store.ts",
        "src/server/workspace-events.ts", "bun.lock"]) await writeFile(path.join(dir, file), "shared")
      await writeFile(path.join(dir, PROFILE_CONTRACT_FILE), PROFILE_CONTRACT)
      const cli = path.join(dir, "bin/stillon")
      await writeFile(cli, await readFile(cli, "utf8") +
        "if(version==='1.0.1')await Bun.write(path.join(process.env.HOME,'.stillon','candidate'),process.env.STILLON_UPDATE_PROBE||'real');")
      if (process.platform === "darwin") {
        const contents = path.join(runtimeAgentBundle(dir), "Contents")
        await mkdir(path.join(contents, "MacOS"), { recursive: true })
        await writeFile(path.join(contents, "Info.plist"), "plist")
        await writeFile(path.join(contents, "MacOS/StillOn Agent"), "helper", { mode: 0o755 })
      }
      const manifestFile = path.join(dir, BUNDLE_FILE)
      await atomicJson(manifestFile, { ...await json<RuntimeBundle>(manifestFile), files: await bundleFiles(dir) })
    }
    const shared = path.join(root, "controllers", crypto.randomUUID())
    await mkdir(shared, { recursive: true })
    const executable = path.join(shared, path.basename(bunRelativePath(process.platform)))
    await link(process.execPath, executable).catch(() => copyFile(process.execPath, executable))
    await copyFile(path.join(oldRuntime, "runtime/controller.js"), path.join(shared, "controller.js"))
    for (const d of [oldDeployment, newDeployment]) {
      d.controllerUpdates = true
      d.controller = path.join(shared, "controller.js")
      d.launch.executable = executable
      delete d.launch.environmentFile
      if (process.platform === "darwin") d.launch.responsibleExecutable = await installAgentHelper(oldRuntime, home)
      else d.launch.windowsWatchdogId = path.basename(shared)
    }
    delete t.updater
    delete t.environmentHash
    t.id = crypto.randomUUID()
    t.isolatedActivation = t.reuseProfile = t.reuseController = true
    t.sourceManifest = { [BUNDLE_FILE]: sha256(JSON.stringify(await verifyBundle(oldRuntime))) }
  }
  await atomicJson(path.join(root, "deployment.json"), oldDeployment)
  await atomicJson(path.join(root, "control.json"), { runtime: oldRuntime, paused: false })
  await atomicJson(path.join(root, TRANSITION_FILE), t)
  let controller: ReturnType<typeof Bun.spawn> | undefined
  const counts = { stop: 0, install: 0, restore: 0, updaterRestore: 0 }
  async function start(d: UpdateDeployment) {
    controller?.kill(); await controller?.exited
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(STILLON_|OPENAI_|ANTHROPIC_|CODEX_|CLAUDE_)/.test(key)))
    controller = Bun.spawn([d.launch.executable, "--no-env-file", d.controller, "serve", root], {
      env: { ...env, HOME: home, USERPROFILE: home, PATH: d.launch.pathEnvironment },
      stdin: "ignore", stdout: Bun.file(path.join(root, "controller.log")), stderr: Bun.file(path.join(root, "controller-errors.log")),
    })
  }
  cleanups.push(async () => {
    await pauseManagedServer(oldDeployment).catch(() => {})
    controller?.kill(); await controller?.exited
    await rm(root, { recursive: true, force: true })
  })
  await start(oldDeployment)
  await waitUntil(async () => (await appStatus(oldDeployment))?.version === "1.0.0")
  const native: TransitionNativeEffects = { check: async () => {}, stopUpdater: async () => { counts.stop++ },
    install: async () => { counts.install++; await start(newDeployment) }, restore: async () => { counts.restore++; await start(oldDeployment) },
    restoreUpdater: async () => { counts.updaterRestore++ }, receipt: () => atomicJson(path.join(root, "desktop-receipt.json"), { fixture: "owned" }) }
  return { root, t, native, counts, dataRoot, environmentFile, start }
}

desktopTest("source -> installer -> prebuilt update -> installer preserves chats, settings, environment and package channel", async () => {
  const f = await fixture()
  const api = createManagedUpdateApi(f.t.oldRuntime, f.root, async () => { throw Error("Unexpected wake") }, async () => { throw Error("Unexpected discovery") })
  expect((await api.read(true)).busy).toBe(true)
  await expect(enqueueUpdate(f.t.oldDeployment, "v1.0.2")).rejects.toThrow("Wait for the desktop")
  expect(await exists(path.join(f.root, "request.json"))).toBe(false)
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(f.t, f.native))
  expect((await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))).phase).toBe("succeeded")
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("original chat history")
  expect(await readFile(path.join(f.dataRoot, "settings.json"), "utf8")).toBe("personal theme and settings")
  expect(await readFile(f.environmentFile, "utf8")).toBe("MIGRATION_FIXTURE_VALUE=retained\n")
  expect((await json<UpdateDeployment>(path.join(f.root, "deployment.json"))).launch.environmentFile).toBe(f.environmentFile)
  expect((await createManagedUpdateApi(f.t.newRuntime, f.root).read()).channel).toBe("package")
  expect(await exists(f.t.oldRuntime)).toBe(true)
  const third = path.join(f.root, "package-release")
  await writeRuntime(third, "1.0.2", true)
  const bundle = await verifyBundle(third)
  const files: Record<string, Uint8Array> = {}
  for (const name of [BUNDLE_FILE, ...Object.keys(bundle.files)]) files[name] = await Bun.file(path.join(third, name)).bytes()
  const archive = await new Bun.Archive(files, { compress: "gzip" }).bytes()
  const artifact = { ...updateTarget(), name: artifactName("1.0.2", bundle.platform, bundle.architecture), size: archive.byteLength, sha256: sha256(archive), buildId: bundle.buildId }
  const urls: string[] = []
  const effects = realUpdateEffects(f.t.newDeployment)
  effects.prepare = state => preparePackage(f.t.newDeployment, state, { probe: (d, r, t) => import("../updater/engine").then(m => m.probeRuntime(d, r, t)),
    download: async url => { urls.push(url); return url.endsWith(".json") ? new TextEncoder().encode(JSON.stringify({ schema: 1, tag: "v1.0.2", artifacts: [artifact] })) : archive } })
  await enqueueUpdate(f.t.newDeployment, "v1.0.2")
  await expect(requestDesktopTransition(third, f.root)).rejects.toThrow("queued update")
  expect(await exists(path.join(f.root, "request.json"))).toBe(true)
  await worker(f.t.newDeployment, { update: effects })
  expect((await json<UpdateState>(path.join(f.root, "state.json"))).phase).toBe("succeeded")
  expect((await appStatus(f.t.newDeployment))?.version).toBe("1.0.2")
  expect(urls).toHaveLength(2)
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("original chat history")
  // Replaying a completed migration must never restore a stale data snapshot.
  await writeFile(path.join(f.dataRoot, "history.json"), "new message after success")
  await executeDesktopTransition(await json(path.join(f.root, TRANSITION_FILE)), f.native)
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("new message after success")
  const active = (await json<{runtime:string}>(path.join(f.root, "control.json"))).runtime
  const fourth = path.join(f.root, "fourth")
  await writeRuntime(fourth, "1.0.3", true)
  const next = { ...f.t.newDeployment, controller: path.join(fourth, "runtime/controller.js"),
    launch: { ...f.t.newDeployment.launch, executable: path.join(fourth, bunRelativePath(process.platform)), workingDirectory: fourth,
      args: f.t.newDeployment.launch.args.map(arg => arg.replace(f.t.newRuntime, fourth)) } }
  await writeFile(path.join(f.dataRoot, "busy-fixture"), "active agent")
  const again: DesktopTransition = { ...f.t, interruptWork: true, id: "after-online", oldRuntime: active, newRuntime: fourth, oldDeployment: f.t.newDeployment,
    newDeployment: next, sourceManifest: await manifest(active, true) }
  await atomicJson(path.join(f.root, TRANSITION_FILE), again)
  await withWorkerLease(again.oldDeployment, () => executeDesktopTransition(again, { ...f.native, install: () => f.start(next) }))
  expect((await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))).phase).toBe("succeeded")
  await rm(path.join(f.dataRoot, "busy-fixture"))
  expect((await appStatus(next))?.version).toBe("1.0.3")
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("new message after success")
}, 120_000)

desktopTest("failed installer activation restores source service, ownership and matched data; failed writes are quarantined", async () => {
  const f = await fixture()
  f.native.receipt = async () => {
    await writeFile(path.join(f.dataRoot, "history.json"), "failed migration write")
    await writeFile(path.join(f.dataRoot, "settings.json"), "failed theme migration")
    throw new Error("Intentional ownership commit failure")
  }
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(f.t, f.native))
  expect((await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))).phase).toBe("rolled-back")
  expect((await json<UpdateDeployment>(path.join(f.root, "deployment.json"))).controller).toBe(f.t.oldDeployment.controller)
  expect(await exists(path.join(f.root, "desktop.json"))).toBe(false)
  expect(await exists(path.join(f.root, "desktop-receipt.json"))).toBe(false)
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("original chat history")
  expect(await readFile(path.join(f.dataRoot, "settings.json"), "utf8")).toBe("personal theme and settings")
  expect(await readFile(path.join(path.dirname(f.dataRoot), ".stillon-after-failed-" + f.t.id, "history.json"), "utf8")).toBe("failed migration write")
  expect((await appStatus(f.t.oldDeployment))?.version).toBe("1.0.0")
  expect(f.counts.restore).toBe(1)
}, 45_000)

desktopTest("source edits stop migration before data or app services are switched", async () => {
  const f = await fixture()
  await writeFile(path.join(f.t.oldRuntime, "private-change.ts"), "keep this source change")
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(f.t, f.native))
  expect((await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))).phase).toBe("failed")
  expect(f.counts.install).toBe(0)
  expect(f.counts.updaterRestore).toBe(1)
  expect((await appStatus(f.t.oldDeployment))?.version).toBe("1.0.0")
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("original chat history")
}, 30_000)

desktopTest("killing a migration worker after candidate startup pauses work and independent recovery restores the source installation", async () => {
  const f = await fixture()
  const script = path.join(f.root, "interrupted.ts")
  await writeFile(script, `
import {executeDesktopTransition} from ${JSON.stringify(pathToFileURL(path.join(import.meta.dir, "transition.ts")).href)};
import {withWorkerLease} from ${JSON.stringify(pathToFileURL(path.join(import.meta.dir, "../updater/entry.ts")).href)};
import {json} from ${JSON.stringify(pathToFileURL(path.join(import.meta.dir, "../updater/files.ts")).href)};
const t=await json(${JSON.stringify(path.join(f.root, TRANSITION_FILE))});
const noop=async()=>{};
await withWorkerLease(t.oldDeployment,()=>executeDesktopTransition(t,{check:noop,stopUpdater:noop,install:noop,restore:noop,restoreUpdater:noop,
receipt:async()=>{await Bun.write(${JSON.stringify(path.join(f.dataRoot, "history.json"))},'interrupted candidate data');await Bun.write(${JSON.stringify(path.join(f.root, "kill-ready"))},'ready');await new Promise(()=>{});}}));
`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("STILLON_")))
  const first = Bun.spawn([process.execPath, script], { env, stdin: "ignore", stdout: "ignore", stderr: Bun.file(path.join(f.root, "migration-errors.log")) })
  cleanups.unshift(async () => { first.kill(); await first.exited })
  await waitUntil(() => exists(path.join(f.root, "kill-ready")), 30_000)
  first.kill(); await first.exited
  await waitUntil(async () => !await appStatus(f.t.oldDeployment))
  // Accelerate the documented stale-lock interval on this disposable fixture.
  await utimes(path.join(f.root, "worker.lock"), new Date(0), new Date(0))
  const pending = await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(pending, f.native))
  expect((await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))).phase).toBe("rolled-back")
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("original chat history")
  expect((await appStatus(f.t.oldDeployment))?.version).toBe("1.0.0")
}, 60_000)


desktopTest("active work is rejected before the updater or application is stopped", async () => {
  const f = await fixture()
  await writeFile(path.join(f.dataRoot, "busy-fixture"), "active agent")
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(f.t, f.native))
  expect((await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))).phase).toBe("failed")
  expect(f.counts.stop).toBe(0)
  expect(f.counts.install).toBe(0)
  expect(f.counts.restore).toBe(0)
  expect((await appStatus(f.t.oldDeployment))?.version).toBe("1.0.0")
  await rm(path.join(f.dataRoot, "busy-fixture"))
}, 30_000)


desktopTest("a failed recovery journal write cannot publish success or unlock user work", async () => {
  const f = await fixture()
  const state: UpdateState = { id: "journal-failure", phase: "verifying", targetTag: "v1.0.1", prepareOnly: false,
    oldRuntime: f.t.oldRuntime, newRuntime: f.t.newRuntime, updatedAt: new Date().toISOString() }
  await atomicJson(path.join(f.root, "state.json"), state)
  await mkdir(path.join(f.root, "transactions"), { recursive: true })
  await writeFile(path.join(f.root, "transactions", state.id), "blocked journal directory")
  const noop = async () => {}
  const engine = new UpdateEngine(f.t.oldDeployment, { prepare: noop, pause: noop, resume: noop, verify: noop })
  engine.state = state
  await expect(engine.save("succeeded")).rejects.toThrow()
  expect(engine.state.phase).toBe("verifying")
  expect((await json<UpdateState>(path.join(f.root, "state.json"))).phase).toBe("verifying")
}, 30_000)

test.skipIf(process.platform !== "darwin")("rejected request preflights and failed journal writes never swap the installed helper", async () => {
  const f = await fixture()
  await rm(path.join(f.root, TRANSITION_FILE))
  const old = f.t.oldDeployment
  const home = old.launch.homeDirectory
  async function helper(runtime: string, bytes: string) {
    const contents = path.join(runtimeAgentBundle(runtime), "Contents")
    await mkdir(path.join(contents, "MacOS"), { recursive: true })
    await writeFile(path.join(contents, "Info.plist"), "plist")
    const executable = path.join(contents, "MacOS/StillOn Agent")
    await writeFile(executable, bytes); await chmod(executable, 0o755)
  }
  await helper(f.t.oldRuntime, "original")
  await installAgentHelper(f.t.oldRuntime, home)
  await helper(f.t.newRuntime, "candidate")
  const bundle = await json<RuntimeBundle>(path.join(f.t.newRuntime, BUNDLE_FILE))
  bundle.files = await bundleFiles(f.t.newRuntime)
  await atomicJson(path.join(f.t.newRuntime, BUNDLE_FILE), bundle)
  const paths = getMacosServicePaths(home)
  await mkdir(paths.launchAgentsDirectory, { recursive: true })
  await writeFile(paths.plistPath, generateLaunchAgentPlist({ ...old.launch, args: [old.controller, "serve", old.root], workingDirectory: old.root, environmentFile: undefined }))
  await writeFile(path.join(paths.launchAgentsDirectory, "com.bzbj.stillon.updater.plist"), macosUpdaterPlist(old))
  const config = path.join(f.t.oldRuntime, "runtime/connect.json")
  await atomicJson(config, { origin: "http://stillon.example.com" })
  await expect(requestDesktopTransition(f.t.newRuntime, f.root)).rejects.toThrow("Connect service configuration")
  expect(await readFile(agentExecutable(home), "utf8")).toBe("original")
  expect(await exists(path.join(f.root, TRANSITION_FILE))).toBe(false)
  await rm(config)
  const busy = path.join(f.dataRoot,"busy-fixture")
  await expect(requestDesktopTransition(f.t.newRuntime,f.root,msg=>{
    if (msg.startsWith("Recording the current")) writeFileSync(busy,"new conversation")
  })).rejects.toThrow("Finish active")
  expect(await exists(path.join(f.root, TRANSITION_FILE))).toBe(false)
  expect(await exists(path.join(f.root, "transactions"))).toBe(false)
  expect(await readdir(path.join(f.root,"controllers"))).toEqual([])
  expect(await readdir(path.join(f.root,"releases"))).toEqual(["installer"])
  await rm(busy)
  await writeFile(path.join(f.root, "transactions"), "block journal directory")
  await expect(requestDesktopTransition(f.t.newRuntime, f.root)).rejects.toThrow()
  expect(await readFile(agentExecutable(home), "utf8")).toBe("original")
  expect(await exists(path.join(f.root, TRANSITION_FILE))).toBe(false)
}, 30000)

test("only the reviewed desktop pair with matching data writers can reuse a profile", () => {
  const file = { size: 1, executable: false, sha256: "a".repeat(64) }
  const old = { schema: 1, buildId: "old", bunVersion: Bun.version, minimumUpdaterProtocol: 1, version: "0.8.8.5", revision: "5e44ca046e5432e5c23ffc508af3e0bfd013f7f1",
    platform: "win32", architecture: "x64", files: { "src/server/event-store.ts": file } } as RuntimeBundle
  const next = { ...old, version: "0.8.8.6" }
  expect(compatibleProfile(old,next)).toBe(true)
  expect(compatibleProfile(undefined,next)).toBe(false)
  expect(compatibleProfile({ ...old, revision: "other" },next)).toBe(false)
  expect(compatibleProfile(old,{ ...next, version: "0.8.9" })).toBe(false)
  expect(compatibleProfile(old,{ ...next, files: {} })).toBe(false)
  expect(compatibleProfile(old,{ ...next, files: { ...old.files, "runtime/connect.json": file } })).toBe(false)
})

test.skipIf(process.platform !== "darwin")("proxy and daily schedule survive while unknown service changes are blocked", () => {
  const launch = { homeDirectory: "/tmp/home", workingDirectory: "/tmp/app", executable: "/tmp/bun", pathEnvironment: "/bin", args: ["serve"] }
  const proxy = { http_proxy: "http://localhost/?a=1&b=2", NO_PROXY: "localhost", no_proxy: "localhost" }
  const expected = generateLaunchAgentPlist(launch)
  const actual = generateLaunchAgentPlist({ ...launch, macosProxy: proxy }).replaceAll("    <key>", "  <key>")
  expect(macServiceProxy(Buffer.from(actual), expected)).toEqual(proxy)
  expect(() => macServiceProxy(Buffer.from(actual.replace("/tmp/bun", "/tmp/other")), expected)).toThrow("custom")
  expect(() => macServiceProxy(Buffer.from(actual.replace("http_proxy", "OTHER")), expected)).toThrow("custom")
  const d: UpdateDeployment = { schema: 1, platform: "darwin", architecture: "x64", launch, root: "/tmp/app", dataRoot: "/tmp/home/.stillon", controller: "/tmp/controller.js", port: 3210, macosDailyUpdater: true }
  expect(macosUpdaterPlist(d)).toContain("<false/><key>StartInterval</key><integer>86400")
  expect(macosUpdaterPlist(d, TRANSITION_WORKER)).toContain("<true/><key>StartInterval</key><integer>60")
})

desktopTest("failed updater restoration before switching records recovery and retries without replacing the app", async () => {
  const f = await fixture()
  const file = path.join(f.root, TRANSITION_FILE)
  const blocked = {
    ...f.native,
    stopUpdater: async () => { throw Error("timer stop failed") },
    restoreUpdater: async () => { throw Error("timer restore denied") },
  }
  await expect(withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(f.t, blocked))).rejects.toThrow("timer restore denied")
  const pending = await json<DesktopTransition>(file)
  expect(pending.phase).toBe("recovery-required")
  expect(pending.error).toContain("timer restore denied")
  expect(await exists(path.join(f.root, "request.json"))).toBe(false)
  await expect(withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(pending, blocked))).rejects.toThrow("timer restore denied")
  expect((await json<DesktopTransition>(file)).phase).toBe("recovery-required")
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(pending, f.native))
  expect((await json<DesktopTransition>(file)).phase).toBe("failed")
  expect(f.counts.updaterRestore).toBe(1)
  expect(f.counts.install).toBe(0)
  expect(f.counts.restore).toBe(0)
  expect((await appStatus(f.t.oldDeployment))?.version).toBe("1.0.0")
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("original chat history")
}, 30_000)

for (const fail of [false, true]) desktopTest("program-only upgrade reuses the registered controller without a snapshot, receipt failure=" + fail, async () => {
  const f = await fixture(true)
  const candidate = path.join(f.dataRoot, "candidate")
  const { t, native } = f
  const active = await verifyBundle(t.oldRuntime)
  const next = await verifyBundle(t.newRuntime)
  expect(await reusableController(t.oldDeployment, active, next)).toBe(true)
  const changed = structuredClone(next)
  changed.files["runtime/controller.js"].sha256 = "d".repeat(64)
  expect(await reusableController(t.oldDeployment, active, changed)).toBe(false)
  let receipts = 0
  const receipt = native.receipt
  native.receipt = async () => {
    receipts++
    expect(await exists(candidate)).toBe(false)
    expect((await json<{ validationId?: string }>(path.join(f.root, "runner.json"))).validationId).toBe(t.id)
    if (fail) throw new Error("Rejected service receipt")
    await receipt()
  }
  await withWorkerLease(t.oldDeployment, () => executeDesktopTransition(t, native))
  const state = await json<UpdateState>(path.join(f.root, "state.json"))
  expect(state.phase).toBe(fail ? "rolled-back" : "succeeded")
  expect(receipts).toBe(1)
  expect(f.counts).toEqual({ stop: 0, install: 0, restore: 0, updaterRestore: 0 })
  expect(state.reuseProfile).toBe(true)
  expect(state.profileAccepted).toBe(fail ? undefined : true)
  for (const name of ["data", "data-manifest.json"]) expect(await exists(path.join(f.root, "transactions", t.id, name))).toBe(false)
  if (fail) expect(await exists(candidate)).toBe(false)
  else expect(await readFile(candidate, "utf8")).toBe("real")
  expect(await readFile(path.join(f.dataRoot, "history.json"), "utf8")).toBe("original chat history")
  expect((await appStatus(t.oldDeployment))?.version).toBe(fail ? "1.0.0" : "1.0.1")
}, 45_000)

for (const action of ["continue", "later", "modified"]) desktopTest("confirmed desktop upgrade waits for a spinning chat and can " + action, async () => {
  const { root, t, dataRoot, native, counts } = await fixture(true)
  t.interruptWork = true
  await atomicJson(path.join(root, TRANSITION_FILE), t)
  const busy = path.join(dataRoot, "busy-fixture.chat")
  await writeFile(busy, "busy")
  const state = () => json<UpdateState>(path.join(root, "state.json")).catch(() => null)
  const run = withWorkerLease(t.oldDeployment, () => executeDesktopTransition(t, native))
  try {
    await waitUntil(async () => (await state())?.idleWaitError?.includes("spinner") ?? false, 15_000)
    expect((await state())?.phase).toBe("waiting-for-idle")
    expect((await appStatus(t.oldDeployment))?.version).toBe("1.0.0")
    expect(await exists(path.join(dataRoot, "candidate"))).toBe(false)
    expect(counts.install).toBe(0)
    if (action === "modified") await writeFile(path.join(t.newRuntime, "src/server/event-store.ts"), "changed")
    if (action === "later") await writeFile(path.join(root, "transactions", t.id, "install-later"), "")
  } finally {
    if (action !== "later") await rm(busy, { force: true })
    await run
  }
  const result = await json<DesktopTransition>(path.join(root, TRANSITION_FILE))
  expect(result.phase).toBe(action === "continue" ? "succeeded" : "failed")
  expect(result.deferred).toBe(action === "later" ? true : undefined)
  expect((await appStatus(t.oldDeployment))?.version).toBe(action === "continue" ? "1.0.1" : "1.0.0")
  expect(await exists(path.join(root, "transactions", t.id, "data"))).toBe(false)
  await rm(busy, { force: true })
}, 45_000)

desktopTest("changing the target inventory after staging cannot activate another build", async () => {
  const f = await fixture()
  const bundle = await verifyBundle(f.t.newRuntime)
  f.t.targetManifestHash = sha256(JSON.stringify(bundle))
  // This worker crashed just after publishing its own request reservation.
  await atomicJson(path.join(f.root, "request.json"), {
    id: f.t.id, phase: "preparing", oldRuntime: f.t.oldRuntime, newRuntime: f.t.newRuntime,
  })
  const name = "dist/client/assets/fixture.js"
  await writeFile(path.join(f.t.newRuntime, name), "altered")
  await atomicJson(path.join(f.t.newRuntime, BUNDLE_FILE), { ...bundle, files: await bundleFiles(f.t.newRuntime) })
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(f.t, f.native))
  const outcome = await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))
  expect(outcome.phase).toBe("failed")
  expect(outcome.error).toContain("package changed")
  expect(await exists(path.join(f.root, "request.json"))).toBe(false)
  expect(f.counts.install).toBe(0)
  expect((await appStatus(f.t.oldDeployment))?.version).toBe("1.0.0")
}, 30_000)

desktopTest("an interrupted installer cannot clear a different reservation even with the same ID", async () => {
  const f = await fixture()
  const file = path.join(f.root, "request.json")
  const other = { id: f.t.id, phase: "preparing", oldRuntime: f.t.oldRuntime, newRuntime: f.t.newRuntime + "-other" }
  await atomicJson(file, other)
  await withWorkerLease(f.t.oldDeployment, () => executeDesktopTransition(f.t, f.native))
  expect((await json<DesktopTransition>(path.join(f.root, TRANSITION_FILE))).phase).toBe("failed")
  expect(await json<typeof other>(file)).toEqual(other)
  expect(f.counts.stop).toBe(0)
  expect(f.counts.install).toBe(0)
}, 30_000)
