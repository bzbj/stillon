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
