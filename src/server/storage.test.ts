import { test, expect, afterEach } from "bun:test"
import { mkdtemp, rm, link, writeFile, mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { EventStore } from "./event-store"
import { inventory } from "./storage"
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

test("allocated blocks count once across links", async () => {
  const root = await fixture()
  const user = path.join(root,"user")
  await mkdir(user)
  await writeFile(path.join(user,"doc"), "x".repeat(16000))
  await link(path.join(user,"doc"),path.join(root,"duplicate"))
  const sizes = await inventory(user,root)
  expect(sizes.packages).toBe(0)
  expect(sizes.user).toBeGreaterThan(0)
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
