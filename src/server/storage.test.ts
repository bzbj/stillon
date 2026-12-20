import { test, expect, afterEach } from "bun:test"
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { EventStore } from "./event-store"
import { storageHandler, storagePath } from "./storage"
import { directRequest } from "./storage-access"
import { backupBatch, manageSnapshots, setBackupPolicy } from "./updater/backup-policy"
import { atomicJson, exists, manifest } from "./updater/files"
import type { UpdateState } from "./updater/model"
const roots: string[] = []
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(),"storage-"))
  roots.push(root)
  return root
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root,{recursive:true,force:true}) })

test("storage rejects forwarded, cross origin, remote and delegated traffic", () => {
  const request = (headers = {}) => new Request("http://127.0.0.1:3210/api/storage", { method:"POST",
    headers:{ host:"127.0.0.1:3210",origin:"http://127.0.0.1:3210","sec-fetch-site":"same-origin","x-stillon-storage":"1", ...headers } })
  expect(directRequest(request(),"local","127.0.0.1",3210)).toBe(true)
  for (const kind of ["remote","external"]) expect(directRequest(request(),kind,"127.0.0.1",3210)).toBe(false)
  for (const h of [{via:"proxy"},{"x-forwarded-for":"127.0.0.1"},{origin:"http://localhost:3210"},{host:"localhost:3210"}])
    expect(directRequest(request(h),"local","127.0.0.1",3210)).toBe(false)
})

test("older chats preserve message content, pagination and later writes", async () => {
  const root = await fixture()
  const store = new EventStore(root)
  await store.initialize()
  const project = await store.openProject(root)
  const chat = await store.createChat(project.id)
  const entry = (i:number) => ({_id:String(i),kind:"assistant_text" as const,text:"Document "+i+" abc".repeat(500),createdAt:Date.now()-40*86400000+i})
  for (let i=0;i<8;i++) await store.appendMessage(chat.id,entry(i))
  chat.updatedAt = Date.now()-35*86400000
  const plan = await store.saveHistorySpace(30,true,()=>false)
  expect(plan.bytes).toBeGreaterThan(0)
  expect((await store.saveHistorySpace(30,false,()=>true)).bytes).toBe(0)
  expect((await store.saveHistorySpace(30,false,()=>false)).bytes).toBe(plan.bytes)
  expect((await store.saveHistorySpace(30,false,()=>false)).bytes).toBe(0)
  await store.appendMessage(chat.id, entry(8))
  const page = await store.getRecentChatHistory(chat.id,3)
  expect(page.messages.at(-1)?._id).toBe("8")
  expect(page.messages.at(-2)).toMatchObject({text:entry(7).text})
  expect(page.history.hasOlder).toBe(true)
  const older = await store.getMessagesPageBefore(chat.id,page.history.olderCursor!,3)
  expect(older.messages.at(-1)).toMatchObject({ text: entry(5).text })
  await store.setChatProvider(chat.id,"codex")
  await store.setSessionToken(chat.id,"test-session")
  const fork = await store.forkChat(chat.id)
  expect((await store.getRecentChatHistory(fork.id,3)).messages).toEqual(page.messages)
})

for (const enabled of [true,false]) test("ten updates keep history and honor consent: "+enabled, async () => {
  const root = await fixture()
  const rows: UpdateState[] = []
  const location = (id:string) => path.join(root,"transactions",id,"data")
  for (let i=0;i<=10;i++) {
    if (i===1) await setBackupPolicy(root,enabled)
    const id = crypto.randomUUID()
    rows.unshift({id,phase:"succeeded",updatedAt:new Date().toISOString(),targetTag:"v1.0."+i,oldRuntime:"r"+i,newRuntime:"r"+(i+1),
      dataExisted:true,backupReady:true,prepareOnly:false,backupBatch:await backupBatch(root)})
    const data = location(id)
    await atomicJson(path.join(data,"file.json"),{i})
    await atomicJson(path.join(path.dirname(data),"data-manifest.json"),await manifest(data))
    await manageSnapshots(root,rows,[],async()=>true)
  }
  expect(await exists(location(rows[10].id))).toBe(true)
  for (let i=0;i<10;i++) expect(await exists(location(rows[i].id))).toBe(!enabled || i<2)
  await setBackupPolicy(root,false)
  await setBackupPolicy(root,true)
  await manageSnapshots(root,rows,[],async()=>true)
  expect(await exists(location(rows[1].id))).toBe(true)
})

test("backup review cannot authorize a replaced snapshot or count a damaged recovery point", async () => {
  const root = await fixture()
  const rows: UpdateState[] = []
  for (let i=0;i<4;i++) {
    const id = crypto.randomUUID()
    rows.push({id,phase:"succeeded",oldRuntime:"app"+i,newRuntime:"next"+i,updatedAt:new Date().toISOString(),targetTag:"v1.0."+i,prepareOnly:false,backupReady:true,dataExisted:true})
    const dir = path.join(root,"transactions",id)
    await atomicJson(path.join(dir,"data","entry"),{i})
    await atomicJson(path.join(dir,"data-manifest.json"),await manifest(path.join(dir,"data")))
  }
  const folder = (i:number) => path.join(root,"transactions",rows[i].id)
  await atomicJson(path.join(folder(1),"data","entry"),{changed:true})
  const review = {action:"review" as const,selected:new Set<string>(),items:[] as import("./updater/backup-policy").BackupReview[],completed:false}
  await manageSnapshots(root,rows,[],async()=>true,review)
  expect(review.items.map(i=>i.version)).toEqual(["v1.0.3"])
  const target = path.join(folder(3),"data")
  await atomicJson(path.join(target,"entry"),{changed:true})
  await atomicJson(path.join(folder(3),"data-manifest.json"),await manifest(target))
  await manageSnapshots(root,rows,[],async()=>true,{...review,action:"remove",selected:new Set([review.items[0].id])})
  expect(await exists(target)).toBe(true)
})

test("Windows storage matches native and mixed separators without aliasing other profiles", () => {
  const home = "C:\\Users\\Example"
  const native = path.win32.join(home, ".stillon")
  for (const data of [home + "/.stillon/data", "C:/Users/Example/.stillon/data", native + "\\data"]) {
    expect(storagePath(path.win32.dirname(data), "win32")).toBe(native)
  }
  for (const other of [home + "/.StillOn", home + "/temp/../.stillon", "D:/Users/Example/.stillon"]) {
    expect(storagePath(other, "win32")).not.toBe(native)
  }
  expect(storagePath("/Users/Example/.stillon", "darwin")).toBe("/Users/Example/.stillon")
})

test.skipIf(process.platform !== "win32")("desktop scan recognizes mixed Windows profile separators and excludes custom installs", async () => {
  const base = await fixture()
  const root = path.join(base, "StillOn", "ManagedUpdates")
  const profile = path.join(base, ".stillon")
  const app = path.join(base, "Programs", "StillOn")
  const original = process.env.LOCALAPPDATA
  try {
    process.env.LOCALAPPDATA = base
    const store = new EventStore(base + "/.stillon/data")
    for (const dir of [app, path.join(profile, "data"), path.join(root, "transactions", "tx", "data")]) {
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, "file"), "x".repeat(16384))
    }
    await atomicJson(path.join(root, "deployment.json"), { root, dataRoot: profile })
    const scan = async (custom: boolean) => {
      const handler = storageHandler(store, custom, () => false)
      const response = await handler(new Request("http://127.0.0.1/api/storage", {method:"POST",body:JSON.stringify({ action:"scan" })}))
      return response.json()
    }
    const stats = await scan(false)
    expect(stats).toMatchObject({managed:true, profile, canMove:false})
    expect(stats).not.toHaveProperty("packages")
    expect((await scan(true)).managed).toBe(false)
    await atomicJson(path.join(root, "deployment.json"), { root, dataRoot: path.join(base, "other") })
    expect((await scan(false)).managed).toBe(false)
  } finally {
    if (original === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = original
  }
})

test("reading the location never waits for history estimates or returns capacity", async () => {
  const dir = await fixture()
  const store = new EventStore(dir)
  await store.initialize()
  await mkdir(path.join(dir, "transcripts"), {recursive:true})
  const handler = storageHandler(store, true, () => false)
  const call = (action: string) => handler(new Request("http://127.0.0.1/api/storage", {
    method:"POST", body: JSON.stringify({ action, days:30 })
  }))
  for (const action of ["enable","disable","review","remove","packages","estimate","save"]) {
    expect((await call(action)).status).toBe(400)
  }
  expect(await (await call("profile")).json()).toEqual({profile:dir, checkMove:false})
  expect(await (await call("location")).json()).toEqual({profile:dir, managed:false, canMove:false})
})

test("idle maintenance gates incompatible rollback, active work, pending updates and recent chats", async () => {
  const { historyMaintenance, historyReady } = await import("./history-maintenance")
  const base = await fixture()
  const root = path.join(base,"ManagedUpdates")
  const profile = path.join(base,"profile")
  const oldRuntime = path.join(root,"releases","previous")
  const runtime = path.join(root,"releases","current")
  const dir = path.join(profile,"data")
  const store = new EventStore(dir)
  await store.initialize()
  const project = await store.openProject(base)
  const chats: {id:string}[] = []
  for (const days of [35, 32, 29]) {
    const chat = await store.createChat(project.id)
    const createdAt = Date.now()-days*86400000
    await store.appendMessage(chat.id,{kind:"assistant_text",_id:"message",text:"work".repeat(1000),createdAt})
    chat.updatedAt = createdAt
    chats.push(chat)
  }
  const save = (name:string,value:object) => atomicJson(path.join(root,name+".json"),value)
  await save("deployment",{root,dataRoot:profile})
  await save("desktop",{phase:"installed",runtime})
  await save("control",{runtime,paused:false})
  await save("runner",{runtime,instance:"demo",stopped:false})
  await save("state",{oldRuntime,newRuntime:runtime,phase:"succeeded"})
  await atomicJson(path.join(oldRuntime,"package.json"),{version:"0.8.9"})
  expect(await historyReady(root,dir,"demo")).toBe(false)
  await atomicJson(path.join(oldRuntime,"package.json"),{version:"0.8.10"})
  expect(await historyReady(root,dir,"other")).toBe(false)
  await save("request",{})
  expect(await historyReady(root,dir,"demo")).toBe(false)
  await rm(path.join(root,"request.json"))
  let busy = true
  const tick = historyMaintenance(store,"demo",()=>busy,()=>root)
  const packed = async (i:number) => (await Bun.file(path.join(dir,"transcripts",chats[i]!.id+".jsonl")).text()).includes("stillonDeflateV1")
  await tick()
  expect(await packed(0)).toBe(false)
  busy = false
  await tick()
  expect(await packed(0)).toBe(true)
  expect(await packed(1)).toBe(false)
  await tick()
  await tick()
  expect(await packed(1)).toBe(true)
  expect(await packed(2)).toBe(false)
  expect((await store.getRecentChatHistory(chats[0]!.id,1)).messages[0]).toMatchObject({text:"work".repeat(1000)})
})

test("only opening a chat restarts its durable 30-day compression window", async () => {
  const dir = await fixture()
  const store = new EventStore(dir)
  await store.initialize()
  const chat = await store.createChat((await store.openProject(dir)).id)
  const day = 86400000
  const old = Date.now() - 40 * day
  await store.appendMessage(chat.id, {kind:"assistant_text", _id:"id", text:"你好".repeat(1024), createdAt:old})
  chat.updatedAt = old
  const file = path.join(dir,"transcripts",chat.id+".jsonl")
  const original = await Bun.file(file).text()
  const pack = async (s:EventStore) => (await s.saveHistorySpace(30,false,()=>false)).bytes
  expect(await pack(store)).toBeGreaterThan(0)
  await store.getRecentChatHistory(chat.id,1)
  expect(await Bun.file(file).text()).toContain("stillonDeflateV1")
  await Promise.all([store.openChatHistory(chat.id), store.openChatHistory(chat.id)])
  expect(await Bun.file(file).text()).toBe(original)
  expect(chat.updatedAt).toBe(old)
  const reopened = new EventStore(dir)
  await reopened.initialize()
  reopened.state.chatsById.get(chat.id)!.updatedAt = old
  expect(await pack(reopened)).toBe(0)
  await atomicJson(file+".access",{openedAt:Date.now()-29*day,packed:false})
  expect(await pack(reopened)).toBe(0)
  await atomicJson(file+".access",{openedAt:Date.now()-30*day,packed:false})
  expect(await pack(reopened)).toBeGreaterThan(0)
  reopened.state.chatsById.get(chat.id)!.updatedAt = Date.now()
  await rm(file+".access")
  await reopened.openChatHistory(chat.id)
  expect(await Bun.file(file).text()).toBe(original)
})
