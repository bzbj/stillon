import { test, expect, afterEach } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import path from "node:path"
import { tmpdir } from "node:os"
import { atomicJson } from "../updater/files"
import type { UpdateDeployment } from "../updater/model"
import type { ServiceRegistration } from "../updater/registration"
import { getMacosServicePaths } from "../service/macos"
import { getWindowsServicePaths } from "../service/windows"
import { checkTaskRetry, installKind, preserveUnregisteredProfile, checkSourceRegistration, ensureDesktopReady, requireFreePort, startRegisteredService } from "./desktop-state"

const dirs:string[] = []
afterEach(async () => { for(const root of dirs.splice(0)) await rm(root,{recursive:true,force:true}) })
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(),"desktop-check-"))
  dirs.push(root)
  const home = path.join(root,"home")
  const control = {runtime:path.join(root,"runtime"),paused:false}
  const runner = {instance:"fixture",runtime:control.runtime,stopped:false,secret:"fixture"}
  const save = (name:string,value:unknown) => atomicJson(path.join(root,name+".json"),value)
  const launch = {homeDirectory:home,workingDirectory:root,args:["--strict-port"],executable:"bun",pathEnvironment:""}
  const deployment:UpdateDeployment = {schema:1,platform:"darwin",architecture:"arm64",controller:"controller",root,launch,port:3210,dataRoot:path.join(home,".stillon")}
  const registration:ServiceRegistration = {schema:1,serviceHash:"fixture",serviceFile:getMacosServicePaths(home).plistPath,platform:"darwin",launch:{...launch,args:["controller","serve",root]}}
  return {root,home,control,runner,save,deployment,registration}
}
test("fresh, registered source, managed source, desktop and incomplete installations",async()=>{
  const {root,save}=await fixture()
  expect(await installKind(root)).toBe("fresh")
  await save("service-registration",{})
  expect(await installKind(root)).toBe("registered-source")
  await save("desktop",{phase:"staged"})
  expect(await installKind(root)).toBe("staged")
  await save("desktop",{phase:"installed"})
  expect(await installKind(root)).toBe("incomplete")
  await save("deployment",{})
  expect(await installKind(root)).toBe("desktop")
  await rm(path.join(root,"desktop.json"))
  expect(await installKind(root)).toBe("managed-source")
})
test("legacy data is copied with verification and an ambiguous profile is left alone",async()=>{
  const {root,home}=await fixture()
  const source=path.join(home,".stillon")
  await mkdir(source,{recursive:true})
  await writeFile(path.join(source,"history"),"workspace and chat")
  const backup=await preserveUnregisteredProfile(home,path.join(home,"Updates"),()=>{})
  expect(await readFile(path.join(backup!,"data","history"),"utf8")).toBe("workspace and chat")
  await mkdir(path.join(home,".kanna"))
  await expect(preserveUnregisteredProfile(home,root,()=>{})).rejects.toThrow("Both")
  expect(await readFile(path.join(source,"history"),"utf8")).toBe("workspace and chat")
})
test("recognize a strict 0.7 CLI layout and reject a custom entry or downgrade",async()=>{
  if (!["win32","darwin"].includes(process.platform)) return
  const {registration:r,home,root}=await fixture()
  r.platform=process.platform as "win32"|"darwin"
  if(r.platform==="win32") r.serviceFile=getWindowsServicePaths(r.launch).taskXml
  r.launch.args=[path.join(root,"bin","stillon"),"--no-open","--strict-port","--port","3210"]
  checkSourceRegistration(r,home,"0.7.0","0.8.7")
  expect(()=>checkSourceRegistration(r,home,"0.8.8","0.8.7")).toThrow("new")
  for (const custom of [["--data-dir", root], ["--data-dir=" + root]]) {
    const launch = {...r.launch, args: [...r.launch.args, ...custom]}
    expect(()=>checkSourceRegistration({...r, launch},home,"0.7.0","0.8.7")).toThrow("Custom")
  }
  r.launch.args.shift()
  expect(()=>checkSourceRegistration(r,home,"0.7.0","0.8.7")).toThrow("Custom")
})
test("a silent TCP owner blocks setup and is never signalled",async()=>{
  const tcp=createServer(s=>s.destroy())
  await new Promise<void>(resolve=>tcp.listen(0,"127.0.0.1",resolve))
  try {
    await expect(requireFreePort((tcp.address() as {port:number}).port)).rejects.toThrow("unavailable")
    expect(tcp.listening).toBe(true)
  } finally { tcp.close() }
})
test("healthy opens without a restart, foreign instance is refused, stopped service is verified after repair",async()=>{
  const {deployment:d,registration,control,runner,save}=await fixture()
  const temp=Bun.serve({port:0,hostname:"127.0.0.1",fetch:()=>new Response()})
  d.port=temp.port!
  await temp.stop(true)
  await save("runner",runner);await save("control",control)
  let owner="fixture",starts=0
  const opts={progress:()=>{},receipt:async()=>registration,status:async()=>owner?{ok:true,port:d.port,updateInstance:owner}:null,
    start:async()=>{starts++;owner="fixture"}}
  expect(await ensureDesktopReady(d,control,opts)).toEqual(runner)
  owner="foreign"
  await expect(ensureDesktopReady(d,control,opts)).rejects.toThrow("ownership")
  expect(starts).toBe(0)
  owner=""
  await expect(ensureDesktopReady(d,control,opts)).rejects.toThrow("missing")
  await mkdir(d.dataRoot,{recursive:true})
  expect(await ensureDesktopReady(d,control,opts)).toEqual(runner)
  expect(starts).toBe(1)
  owner=""
  await save("state",{phase:"rolling-back"})
  await expect(ensureDesktopReady(d,control,opts)).rejects.toThrow("pending")
  expect(starts).toBe(1)
})
test("repair issues start only, never stop or overwrite",async()=>{
  const {deployment:d,registration:r}=await fixture()
  const commands:string[][]=[]
  const run=async (_:string,args:string[])=>{commands.push(args);return {code:0,signal:null,stderr:"",stdout:""}}
  if(process.getuid) {
    await startRegisteredService(d,r,run)
    expect(commands.pop()?.[0]).toBe("kickstart")
    expect(commands.pop()?.[0]).toBe("print")
  }
  r.platform=d.platform="win32"
  r.serviceFile=getWindowsServicePaths(r.launch).taskXml
  await startRegisteredService(d,r,run)
  expect(commands.pop()?.[0]).toBe("/Run")
  r.launch.args=[]
  await expect(startRegisteredService(d,r,run)).rejects.toThrow("registration")
  expect(commands).toHaveLength(0)
})

test("blocked task retry refuses a replaced registration before setup", () => {
  const current = { schema: 1, platform: "win32", serviceFile: "service.xml", serviceHash: "hash",
    nativeHash: "task", launch: { workingDirectory: "original" } } as ServiceRegistration
  const original = { ...current, windowsCommand: "from XML" }
  checkTaskRetry(original, current)
  for (const change of [{ nativeHash: "changed" }, { serviceHash: "changed" }, { serviceFile: "other.xml" },
    { launch: { ...current.launch, workingDirectory: "other" } }, { platform: "darwin" as const }]) {
    expect(() => checkTaskRetry(original, { ...current, ...change })).toThrow("registration changed")
  }
})

test("verified repair explicitly re-arms a blocked controller only after checking its port", async () => {
  const {deployment, control, runner, save, registration} = await fixture()
  const tcp = createServer()
  await new Promise<void>(resolve => tcp.listen(0,"127.0.0.1",resolve))
  deployment.port = (tcp.address() as {port:number}).port
  await mkdir(deployment.dataRoot,{recursive:true})
  await save("control",control)
  await save("runner",{...runner,stopped:true,restart:{blocked:true,failures:1,after:0}})
  let starts = 0
  const opts = {receipt:async()=>registration, progress:()=>{}, start:async()=>{starts++},
    status:async()=>{
      if (!(await Bun.file(path.join(deployment.root,"control.json")).json()).attempt) return null
      await save("runner",runner)
      return {ok:true,port:deployment.port,updateInstance:runner.instance}
    }}
  try {
    await expect(ensureDesktopReady(deployment,control,opts)).rejects.toThrow("unavailable")
    expect(starts).toBe(0)
  } finally { await new Promise<void>(resolve=>tcp.close(()=>resolve())) }
  expect(await ensureDesktopReady(deployment,control,opts)).toEqual(runner)
  expect(starts).toBe(1)
})

test("only verified obsolete requests may be archived by the desktop installer", async()=>{
  const { deployment, control, root, save }=await fixture()
  const { retireObsoleteRequest }=await import("./desktop-state")
  const { readdir }=await import("node:fs/promises")
  await save("control",control)
  const request={id:crypto.randomUUID(),phase:"queued",oldRuntime:control.runtime,targetTag:"v0.7.9"}
  let archived=0
  const attempt=()=>retireObsoleteRequest(deployment,control,"0.9.7",()=>{archived++})
  for (const change of [{targetTag:"v0.9.8"},{phase:"preparing"},{oldRuntime:"other"},{id:"unknown"}]) {
    await save("request",{...request,...change})
    await attempt()
    expect(archived).toBe(0)
  }
  await save("request",request)
  await save("state",{phase:"recovery-required"})
  await attempt()
  expect(archived).toBe(0)
  await save("state",{phase:"rolled-back"})
  await attempt()
  await attempt()
  expect(archived).toBe(1)
  const record=(await readdir(root)).find(n=>n.startsWith("obsolete-request-"))
  expect(await Bun.file(path.join(root,record!)).json()).toEqual(request)
  expect(await Bun.file(path.join(root,"request.json")).exists()).toBe(false)
})

test("a stopped installation waits for an abandoned unregistered worker lock and rechecks ownership", async () => {
  const {deployment, root, runner, registration, control, save} = await fixture()
  const { utimes } = await import("node:fs/promises")
  const temp = Bun.serve({hostname: "127.0.0.1", port: 0, fetch: () => new Response()})
  deployment.port = temp.port!
  await temp.stop(true)
  await save("control", control)
  await save("runner", runner)
  await mkdir(deployment.dataRoot, { recursive: true })
  const lock = path.join(root, "worker.lock")
  await mkdir(lock)
  let started = 0
  let waited = false
  const options = { receipt: async () => registration, version: "0.9.7",
    progress: (message: string) => { if (message.includes("Waiting")) { waited = true; return utimes(lock, new Date(0), new Date(0)) } },
    start: async () => { started++ },
    status: async () => started ? {ok: true, port: deployment.port, version: "0.9.7", updateInstance: runner.instance} : null }
  expect(await ensureDesktopReady(deployment, control, options)).toEqual(runner)
  expect(waited).toBe(true)
  expect(started).toBe(1)
  await expect(ensureDesktopReady(deployment, control, { ...options, version: "0.9.8" })).rejects.toThrow("ownership")
  expect(started).toBe(1)
})

test("a matching, obsolete preparation is archived only before any switch and with a consistent journal", async () => {
  const { deployment, control, root, save } = await fixture()
  const { retireObsoleteRequest } = await import("./desktop-state")
  const { readdir } = await import("node:fs/promises")
  const { json } = await import("../updater/files")
  await save("control", control)
  const state = { id: crypto.randomUUID(), phase: "preparing", targetTag: "v0.7.9", oldRuntime: control.runtime,
    newRuntime: path.join(root, "releases", "obsolete"), prepareOnly: true, updatedAt: new Date(0).toISOString() }
  const active = path.join(root, "state.json")
  const journal = path.join(root, "transactions", state.id, "journal.json")
  const run = () => retireObsoleteRequest(deployment, control, "0.9.7", () => {})
  for (const change of [{ targetTag: "v0.9.8" }, { phase: "pausing" }, { phase: "recovery-required" },
    { backupReady: true }, { newMayHaveStarted: true }, { oldRuntime: "other" }, { targetTag: "../future" }]) {
    const held = { ...state, ...change }
    await save("state", held)
    await atomicJson(journal, held)
    await run()
    expect(await json<typeof held>(active)).toEqual(held)
  }
  await save("state", state)
  await atomicJson(journal, { ...state, phase: "starting" })
  await run()
  expect(await json<typeof state>(active)).toEqual(state)
  await atomicJson(journal, state)
  await run()
  await run()
  const records = (await readdir(root)).filter(name => name.startsWith("obsolete-state-"))
  expect(records).toHaveLength(1)
  expect(await json<typeof state>(path.join(root, records[0]!))).toEqual(state)
  expect((await json<typeof state>(active)).phase).toBe("failed")
  expect(await json<typeof state>(journal)).toEqual(await json<typeof state>(active))
})

test("only desktop upgrades crossing the required Preview 3 bridge need the intermediate installer", async () => {
  const { requireDesktopBridge } = await import("./desktop-state")
  for (const version of ["0.7.9", "0.8.10", "0.8.10.2"]) {
    expect(() => requireDesktopBridge(version, "0.9.7")).toThrow("https://stillon.cc/setup/preview-3/")
    expect(() => requireDesktopBridge(version, "0.8.10.3")).not.toThrow()
    expect(() => requireDesktopBridge(version, version)).not.toThrow()
  }
  for (const version of ["0.8.10.3", "0.8.10.19", "0.9.0"]) requireDesktopBridge(version, "0.9.7")
})

test("an installer checks a foreign listener or redirect before staging without sending a control command", async () => {
  const { checkDesktopListener } = await import("./desktop-state")
  const { deployment, runner, control, save } = await fixture()
  let mode = "redirect"
  const calls: string[] = []
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url)
    calls.push(request.method + " " + url.pathname)
    if (mode === "redirect" && url.pathname === "/health") return Response.redirect(url.origin + "/other")
    return Response.json({ ok: true, updateInstance: mode, version: "0.9.7", port: deployment.port })
  } })
  deployment.port = server.port!
  await save("runner", runner)
  const check = () => checkDesktopListener(deployment, control, "0.9.7")
  try {
    await expect(check()).rejects.toThrow("unavailable")
    mode = "foreign"
    await expect(check()).rejects.toThrow("ownership")
    mode = runner.instance
    await check()
    expect(calls).toEqual(["GET /health", "GET /health", "GET /health"])
  } finally { await server.stop(true) }
  await check()
})

test("a responding workspace behind the verification gate is not ready for a browser or another stop", async () => {
  const { deployment, control, runner, save } = await fixture()
  await save("runner", runner)
  let reads = 0
  const options = {
    receipt: async (): Promise<never> => { throw new Error("Unexpected repair") },
    progress: () => {},
    timeout: 1000,
    status: async () => ({ ok: true, port: deployment.port, updateInstance: runner.instance, updateReady: ++reads > 1 }),
  }
  expect(await ensureDesktopReady(deployment, control, options)).toEqual(runner)
  expect(reads).toBeGreaterThan(1)
  reads = 0
  await expect(ensureDesktopReady(deployment, control, { ...options,
    status: async () => ({ ...await options.status(), updateInstance: reads === 1 ? runner.instance : "replacement" }),
  })).rejects.toThrow("ownership")
  await expect(ensureDesktopReady(deployment, control, { ...options, timeout: 10,
    status: async () => ({ ...await options.status(), updateReady: false }),
  })).rejects.toThrow("ready")
})

test("the same version and consent checks apply to a staged first install and a running app", async () => {
  const { desktopUpgradeRequested } = await import("./desktop-state")
  expect(desktopUpgradeRequested("0.9.7", "0.9.7", false)).toBe(false)
  expect(desktopUpgradeRequested("0.9.7", "0.9.6", false)).toBe(false)
  expect(desktopUpgradeRequested("0.9.7", "0.9.8", true)).toBe(true)
  expect(() => desktopUpgradeRequested("0.9.7", "0.9.8", false)).toThrow("confirm")
  expect(() => desktopUpgradeRequested("0.9.7", "0.9.6", true)).toThrow("older")
  expect(() => desktopUpgradeRequested("0.7.9", "0.9.8", true)).toThrow("Preview 3")
})
