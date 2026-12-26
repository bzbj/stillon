import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { requireFreePort } from "../distribution/desktop-state"
import { appStatus, appCommand, localFetch, pauseManagedServer, resumeManagedServer, UpdateBusyError } from "./control"
import { atomicJson, exists, json } from "./files"
import { verifyRuntime } from "./engine"
import { stopOrphanedApp } from "./processes"
import { updateTarget, type UpdateDeployment, type UpdateRunnerStatus, type UpdateState } from "./model"

const supported = process.platform === "win32" || process.platform === "darwin"
const entry = path.join(import.meta.dir, "entry.ts")

async function waitFor(test: () => Promise<boolean>, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { if (await test()) return; await Bun.sleep(100) }
  throw new Error("Fixture timed out")
}

async function writeRuntime(directory: string, version: string, linger = false) {
  await mkdir(path.join(directory, "bin"), { recursive: true })
  await mkdir(path.join(directory, "dist/client/assets"), { recursive: true })
  await writeFile(path.join(directory, "package.json"), JSON.stringify({ type: "module", version }))
  await writeFile(path.join(directory, "dist/client/index.html"), '<html><script src="/assets/app.js"></script></html>')
  await writeFile(path.join(directory, "dist/client/assets/app.js"), `console.log(${JSON.stringify(version)})`)
  const appControl = pathToFileURL(path.join(import.meta.dir, "app-control.ts")).href
  await writeFile(path.join(directory, "bin/stillon"), `
import path from 'node:path';
import {existsSync} from 'node:fs';
import {createManagedAppControl} from ${JSON.stringify(appControl)};
const root=path.resolve(import.meta.dir,'..');
const data=path.join(process.env.HOME,'.stillon');
const version=${JSON.stringify(version)};
await Bun.write(path.join(data,'history.json'),version==='1.0.0' ? 'original' : 'migrated');
if(version!=='1.0.0') await Bun.write(path.join(data,'new-schema.json'),'new');
const control=createManagedAppControl({chatStatuses:()=>new Map(),instance:process.env.STILLON_UPDATE_INSTANCE,secret:process.env.STILLON_UPDATE_SECRET,verifying:process.env.STILLON_UPDATE_VERIFYING==='1',busy:()=>existsSync(path.join(data,'busy')),shutdown:async()=>{await server.stop(true);process.emit('SIGTERM')}});
const server=Bun.serve({hostname:'127.0.0.1',port:Number(process.argv[process.argv.indexOf('--port')+1]),fetch(req){
const result=control.handle(req,'127.0.0.1');if(result)return result;
const route=new URL(req.url).pathname;
if(route==='/health')return Response.json({ok:true,port:server.port,version,updateInstance:control.instance,updateProtocol:1});
return new Response(Bun.file(path.join(root,'dist/client',route==='/'?'index.html':route.slice(1))));
}});
await new Promise(resolve=>process.once('SIGTERM',resolve));
await server.stop(true);
${linger ? "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000);" : ""}
`)
}

test.skipIf(!supported)("controller resumes interrupted verification on startup and restores old data without a worker", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-controller-"))
  let controller: ReturnType<typeof Bun.spawn> | undefined
  let firstWorker: ReturnType<typeof Bun.spawn> | undefined
  let deployment: UpdateDeployment | undefined
  try {
    const old = path.join(root, "old")
    const next = path.join(root, "new")
    await writeRuntime(old, "1.0.0")
    await writeRuntime(next, "1.0.1")
    const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) })
    const port = reserve.port!
    await reserve.stop(true)
    const home = path.join(root, "home")
    await mkdir(path.join(home, ".stillon"), { recursive: true })
    deployment = { schema: 1, ...updateTarget(), root, controller: entry, dataRoot: path.join(home, ".stillon"), port,
      launch: { executable: process.execPath, workingDirectory: old, homeDirectory: home, pathEnvironment: process.env.PATH ?? "",
        args: [path.join(old, "bin", "stillon"), "--port", String(port), "--no-open", "--strict-port"] } }
    await atomicJson(path.join(root, "deployment.json"), deployment)
    await atomicJson(path.join(root, "control.json"), { runtime: old, paused: false })
    controller = Bun.spawn([process.execPath, entry, "serve", root], { stdin: "ignore", stdout: Bun.file(path.join(root, "controller.log")), stderr: Bun.file(path.join(root, "controller-errors.log")) })
    await verifyRuntime(deployment, old)
    const state: UpdateState = { id: randomUUID(), phase: "queued", targetTag: "v1.0.1", prepareOnly: false,
      oldRuntime: old, newRuntime: next, updatedAt: new Date().toISOString() }
    await atomicJson(path.join(root, "state.json"), state)
    const workerScript = path.join(root, "crash-worker.ts")
    await writeFile(workerScript, `
import {UpdateEngine,realUpdateEffects} from ${JSON.stringify(pathToFileURL(path.join(import.meta.dir, "engine.ts")).href)};
import {atomicJson,json} from ${JSON.stringify(pathToFileURL(path.join(import.meta.dir, "files.ts")).href)};
const root=${JSON.stringify(root)};
const d=await json(root+'/deployment.json');
const token='fixture-only-lease';
const lease=Bun.serve({hostname:'127.0.0.1',port:0,fetch:r=>r.headers.get('authorization')==='Bearer '+token?new Response(token):new Response(null,{status:403})});
await atomicJson(root+'/lease.json',{port:lease.port,token});
const effects=realUpdateEffects(d);effects.prepare=async()=>{};
const verify=effects.verify;effects.verify=async runtime=>{await verify(runtime);await Bun.write(root+'/kill-now','ready');await new Promise(()=>{})};
await new UpdateEngine(d,effects).execute();
`)
    firstWorker = Bun.spawn([process.execPath, workerScript], { stdin: "ignore", stdout: "ignore", stderr: Bun.file(path.join(root, "first-worker-errors.log")) })
    await waitFor(() => exists(path.join(root, "kill-now")), 30_000)
    expect(controller.exitCode).toBeNull()
    expect((await json<UpdateState>(path.join(root, "state.json"))).phase).toBe("verifying")
    expect(await Bun.file(path.join(home, ".stillon/history.json")).text()).toBe("migrated")
    firstWorker.kill()
    await firstWorker.exited
    await waitFor(async () => {
      const status = await json<UpdateRunnerStatus>(path.join(root, "runner.json"))
      return status.stopped && !await appStatus(deployment!)
    })
    expect(controller.exitCode).toBeNull()
    controller.kill()
    await controller.exited
    deployment.controllerUpdates = true
    await atomicJson(path.join(root, "deployment.json"), deployment)
    controller = Bun.spawn([process.execPath, entry, "serve", root], { stdin: "ignore", stdout: "ignore", stderr: Bun.file(path.join(root, "recovery-errors.log")) })
    await waitFor(async () => (await json<UpdateState>(path.join(root, "state.json"))).phase === "rolled-back", 50_000)
    expect((await json<UpdateState>(path.join(root, "state.json"))).phase).toBe("rolled-back")
    expect(await Bun.file(path.join(home, ".stillon/history.json")).text()).toBe("original")
    expect(await Bun.file(path.join(home, ".stillon/new-schema.json")).exists()).toBe(false)
    expect(await Bun.file(path.join(home, `.stillon-after-failed-${state.id}/history.json`)).text()).toBe("migrated")
    await verifyRuntime(deployment, old)
  } catch (error) {
    for (const file of ["controller-errors.log", "first-worker-errors.log", "recovery-errors.log"]) {
      if (await exists(path.join(root, file))) console.error(await Bun.file(path.join(root, file)).text())
    }
    throw error
  } finally {
    firstWorker?.kill()
    if (deployment && controller?.exitCode === null) {
      await pauseManagedServer(deployment).catch(() => {})
    }
    controller?.kill()
    await Promise.all([controller?.exited, firstWorker?.exited])
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

test.skipIf(!supported)("a managed bind failure reports EADDRINUSE and preserves per-instance stderr", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-bind-failure-"))
  // Model a separate program owning the port. In-process HTTP listeners can
  // keep accepted sockets alive on Windows even after stop(true) resolves.
  const blocker = Bun.spawn([process.execPath, "--no-env-file", "-e", `
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("occupied", { status: 503 }) })
    await Bun.write("port.tmp", String(server.port))
    await require("node:fs/promises").rename("port.tmp", "port")
    setTimeout(() => process.exit(1), 30_000)
  `], { cwd: root, stdin: "ignore", stdout: "ignore", stderr: "inherit" })
  async function releasePort() {
    if (blocker.exitCode === null && blocker.signalCode == null) blocker.kill()
    await blocker.exited
  }
  let controller: ReturnType<typeof Bun.spawn> | undefined
  try {
    const portFile = path.join(root, "port")
    await waitFor(() => exists(portFile), 5_000)
    const port = Number(await Bun.file(portFile).text())
    expect(port).toBeGreaterThan(0)
    const runtime = path.join(root, "runtime")
    await writeRuntime(runtime, "1.0.0")
    const config: UpdateDeployment = { schema: 1, ...updateTarget(), root, controller: entry,
      dataRoot: path.join(root, "home", ".stillon"), port,
      launch: { executable: process.execPath, workingDirectory: runtime, homeDirectory: path.join(root, "home"), pathEnvironment: process.env.PATH ?? "",
        args: [path.join(runtime, "bin", "stillon"), "--port", String(port), "--strict-port", "--no-open"] } }
    await atomicJson(path.join(root, "deployment.json"), config)
    await atomicJson(path.join(root, "control.json"), { runtime, paused: false })
    controller = Bun.spawn([process.execPath, entry, "serve", root], { stdout: "ignore", stderr: "ignore" })
    await waitFor(() => exists(path.join(root, "application-exit.json")))
    await expect(verifyRuntime(config, runtime, 1_000)).rejects.toThrow("EADDRINUSE")
    const exit = await json<{ stderrLog: string }>(path.join(root, "application-exit.json"))
    // Neither a supervisor tick nor restarting the supervisor resets a port conflict.
    const blocked = await json<UpdateRunnerStatus>(path.join(root, "runner.json"))
    expect(blocked.restart?.blocked).toBe(true)
    expect(blocked.stopped).toBe(true)
    await Bun.sleep(1_500)
    controller.kill(); await controller.exited
    controller = Bun.spawn([process.execPath, entry, "serve", root], { stdout: "ignore", stderr: "ignore" })
    await Bun.sleep(1_500)
    expect((await json<UpdateRunnerStatus>(path.join(root, "runner.json"))).instance).toBe(blocked.instance)
    expect(controller.exitCode).toBeNull()
    expect(await Bun.file(exit.stderrLog).text()).toContain("EADDRINUSE")
    const occupied = await localFetch(`http://127.0.0.1:${port}/`)
    expect(occupied.status).toBe(503)
    expect(await occupied.text()).toBe("occupied")
    await releasePort()
    // Only signal an explicit retry after the test listener releases the port.
    // A premature attempt would consume the retry and block the supervisor again.
    await waitFor(async () => {
      try { await requireFreePort(config.port); return true }
      catch { return false }
    }, 3_000).catch(() => { throw new Error("The test listener did not release its port before retry") })
    await resumeManagedServer(config, runtime)
    await waitFor(async () => {
      const state = await json<UpdateRunnerStatus>(path.join(root, "runner.json"))
      if (state.instance !== blocked.instance && state.restart?.blocked) {
        throw new Error(`Managed restart was blocked after retry: ${state.error}`)
      }
      return (await appStatus(config))?.version === "1.0.0"
    })
    const restarted = await json<UpdateRunnerStatus>(path.join(root,"runner.json"))
    expect(restarted.instance).not.toBe(blocked.instance)
    expect(restarted.restart?.blocked).toBeFalsy()
    await Bun.write(path.join(config.dataRoot,"busy"),"yes")
    await expect(pauseManagedServer(config,{ restoreOnFailure:true })).rejects.toBeInstanceOf(UpdateBusyError)
    expect((await json<{paused:boolean}>(path.join(root,"control.json"))).paused).toBe(false)
    await rm(path.join(config.dataRoot,"busy"))
    await pauseManagedServer(config)
  } finally {
    await atomicJson(path.join(root, "control.json"), { runtime: "", paused: true })
    if (controller) {
      await waitFor(async () => (await json<UpdateRunnerStatus>(path.join(root, "runner.json"))).stopped).catch(() => {})
      controller.kill(); await controller.exited
    }
    await releasePort()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

for (const interruptWork of [false, true]) test.skipIf(!supported)(`managed shutdown handles a lingering owned child without affecting siblings (interruptWork=${interruptWork})`, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-stalled-exit-"))
  let controller: ReturnType<typeof Bun.spawn> | undefined
  let sibling: ReturnType<typeof Bun.spawn> | undefined
  let deployment: UpdateDeployment | undefined
  try {
    const runtime = path.join(root, "runtime"), home = path.join(root, "home")
    await writeRuntime(runtime, "1.0.0", true)
    await mkdir(path.join(home, ".stillon"), { recursive: true })
    const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) })
    const port = reservation.port!; await reservation.stop(true)
    deployment = { schema: 1, ...updateTarget(), root, controller: entry, dataRoot: path.join(home, ".stillon"), port,
      launch: { executable: process.execPath, workingDirectory: runtime, homeDirectory: home, pathEnvironment: process.env.PATH ?? "",
        args: [path.join(runtime, "bin", "stillon"), "--port", String(port), "--no-open", "--strict-port"] } }
    await atomicJson(path.join(root, "deployment.json"), deployment)
    await atomicJson(path.join(root, "control.json"), { runtime, paused: false })
    controller = Bun.spawn([process.execPath, entry, "serve", root], { stdin: "ignore", stdout: "ignore", stderr: Bun.file(path.join(root, "controller-errors.log")) })
    sibling = Bun.spawn([process.execPath, "-e", "setInterval(()=>{},1000)"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    await verifyRuntime(deployment, runtime)
    const status = await json<UpdateRunnerStatus>(path.join(root, "runner.json"))
    const busy = path.join(home, ".stillon/busy")
    await writeFile(busy, "active")
    await expect(appCommand(deployment, status.secret, "pause")).rejects.toThrow("Finish active agent")
    expect((await appStatus(deployment))?.updateInstance).toBe(status.instance)
    expect(sibling.exitCode).toBeNull()
    if (!interruptWork) await rm(busy)
    await pauseManagedServer(deployment, { interruptWork })
    expect((await json<UpdateRunnerStatus>(path.join(root, "runner.json"))).stopped).toBe(true)
    expect(await appStatus(deployment)).toBeNull()
    expect(controller.exitCode).toBeNull()
    expect(sibling.exitCode).toBeNull()
    expect(await Bun.file(path.join(home, ".stillon/history.json")).text()).toBe("original")
  } catch (error) {
    if (await exists(path.join(root, "controller-errors.log"))) console.error(await Bun.file(path.join(root, "controller-errors.log")).text())
    throw error
  } finally {
    controller?.kill(); sibling?.kill()
    await Promise.all([controller?.exited, sibling?.exited])
    if (deployment && await exists(path.join(root, "runner.json"))) await stopOrphanedApp(deployment, await json<UpdateRunnerStatus>(path.join(root, "runner.json")), { force: true })
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

test.skipIf(!supported)("a real controller validates the new service on the registered port with an isolated home before opening user data", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-isolated-start-"))
  const reserve = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) })
  const port = reserve.port!
  await reserve.stop(true)
  const home = path.join(root, "home")
  const runtime = path.join(root, "new")
  const deployment: UpdateDeployment = { schema: 1, ...updateTarget(), root, controller: entry, dataRoot: path.join(home, ".stillon"), port,
    launch: { executable: process.execPath, workingDirectory: runtime, homeDirectory: home, pathEnvironment: process.env.PATH ?? "",
      args: [path.join(runtime, "bin", "stillon"), "--port", String(port), "--no-open", "--strict-port"] } }
  const id = randomUUID()
  const probe = path.join(root, "transactions", id, "probe")
  const state: UpdateState = { id, phase: "verifying", reuseProfile: true, isolatedActivation: true, newMayHaveStarted: true,
    targetTag: "v1.0.1", prepareOnly: false, oldRuntime: path.join(root, "old"), newRuntime: runtime, updatedAt: new Date().toISOString() }
  let child: ReturnType<typeof Bun.spawn> | undefined
  const lease = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(id) })
  try {
    await mkdir(probe, { recursive: true })
    await mkdir(deployment.dataRoot, { recursive: true })
    await writeFile(path.join(deployment.dataRoot, "history.json"), "original")
    await writeRuntime(runtime, "1.0.1")
    await atomicJson(path.join(root, "deployment.json"), deployment)
    await atomicJson(path.join(root, "lease.json"), { port: lease.port, token: id })
    await atomicJson(path.join(root, "state.json"), state)
    await resumeManagedServer(deployment, runtime, id)
    child = Bun.spawn([process.execPath, "--no-env-file", entry, "serve", root],
      { stdin: "ignore", stdout: Bun.file(path.join(root, "out.log")), stderr: Bun.file(path.join(root, "err.log")) })
    await verifyRuntime(deployment, runtime, 10_000, id)
    const runner = await json<UpdateRunnerStatus>(path.join(root, "runner.json"))
    expect(runner.validationId).toBe(id)
    expect(await Bun.file(path.join(probe, "activation-" + runner.instance, "home/.stillon/history.json")).text()).toBe("migrated")
    await expect(verifyRuntime(deployment, runtime, 300)).rejects.toThrow("application profile")
    expect(await Bun.file(path.join(deployment.dataRoot, "history.json")).text()).toBe("original")
    expect(await exists(path.join(deployment.dataRoot, "new-schema.json"))).toBe(false)
    await pauseManagedServer(deployment, { interruptWork: true })
    await atomicJson(path.join(root, "state.json"), { ...state, profileAccepted: true, phase: "starting" })
    await resumeManagedServer(deployment, runtime)
    await verifyRuntime(deployment, runtime, 10_000)
    expect((await appStatus(deployment))?.updateInstance).not.toBe(runner.instance)
    expect(await Bun.file(path.join(deployment.dataRoot, "history.json")).text()).toBe("migrated")
    await pauseManagedServer(deployment)
  } finally {
    child?.kill()
    await child?.exited
    await lease.stop(true)
    if (await exists(path.join(root, "runner.json"))) await stopOrphanedApp(deployment, await json(path.join(root, "runner.json")))
    await rm(root, { recursive: true, force: true })
  }
}, 40_000)
