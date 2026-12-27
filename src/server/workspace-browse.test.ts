import { test, expect, spyOn } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { startStillOnServer } from "./server"
import { browseInput } from "./conversation-api"
import { PreviewFiles } from "./preview-files"
import { browseWorkspace } from "./workspace-browse"
import type { AgentCoordinator } from "./agent"

test("workspace reads filter on the executor, page metadata and avoid enumeration for an ID", async () => {
  const root = await mkdtemp(join(tmpdir(),"stillon-pages-"))
  const app = await startStillOnServer({
    dataDir:join(root,"data"),discoveryHome:root,port:0,
    codexModelDiscovery:{discover:async()=>{throw Error("offline")}},
    connect:{origin:"http://127.0.0.1:1"},
  })
  try {
    const dir = join(root,"work")
    await mkdir(dir)
    const store = app.store
    const project = await store.openProject(dir,"Home")
    const agent = {getActiveRunId:()=>null} as unknown as AgentCoordinator
    const preview = new PreviewFiles(id => store.getProject(id)?.localPath)
    const read = (input:unknown, caller = "scope") => browseWorkspace(new Request("http://127.0.0.1/"),
      browseInput.parse(input),project.id,store,agent,preview,caller)
    for (let n=0;n<13;n++) {
      const {id} = await store.createChat(project.id)
      await store.renameChat(id,n === 0 ? "Sales forecast" : "Report "+n)
      if (n === 1) await store.archiveChat(id)
    }
    const first = await (await read({kind:"conversations"})).json()
    expect(first.conversations).toHaveLength(10)
    const more = await (await read({kind:"conversations",offset:first.nextOffset})).json()
    expect(more.conversations).toHaveLength(2)
    expect(more.nextOffset).toBeNull()
    const found = await (await read({kind:"conversations",query:"FORECAST"})).json()
    expect(found.conversations).toHaveLength(1)
    const id = found.conversations[0].id
    for(let n=0;n<18;n++) await store.appendMessage(id,{kind:"assistant_text",text:"Message "+n,
      _id:crypto.randomUUID(),createdAt:Date.now()})
    const messages = {kind:"messages",conversationId:id}
    const list = store.listChatsByProject
    store.listChatsByProject = () => {throw Error("unexpected catalog")}
    try {
      const latest = await (await read(messages)).json()
      expect(latest.messages).toHaveLength(10)
      expect(latest.messages.at(-1).text).toBe("Message 17")
      const older = await (await read({...messages,before:latest.olderCursor})).json()
      expect(older.messages).toHaveLength(8)
      expect(older.messages.at(0).text).toBe("Message 0")
    } finally { store.listChatsByProject = list }
    const long = "文档".repeat(32000)
    await store.appendMessage(id,{kind:"assistant_text",text:long,_id:crypto.randomUUID(),createdAt:Date.now()})
    let part:number|null = 0
    let serialized = ""
    while(part !== null) {
      const bytes = await (await read({...messages,part})).text()
      expect(Buffer.byteLength(bytes)).toBeLessThanOrEqual(64*1024)
      const fragment = JSON.parse(bytes)
      serialized += fragment.messagesJsonPart
      part = fragment.nextPart
    }
    expect(JSON.parse(serialized).at(-1).text).toBe(long)
    await store.archiveChat(id)
    expect((await read(messages)).status).toBe(404)
    for (let n=0;n<35;n++) await writeFile(join(dir,"sample"+n+".txt"),"never sent")
    const files = await (await read({kind:"files"})).json()
    expect(files.entries).toHaveLength(30)
    expect(files.nextOffset).toBe(30)
    expect(JSON.stringify(files)).not.toContain("never sent")
    expect((await (await read({kind:"files",offset:30})).json()).entries).toHaveLength(5)
    const search = await (await read({kind:"files",query:"SAMPLE34"})).json()
    expect(search.entries.map((e:{name:string})=>e.name)).toEqual(["sample34.txt"])
    for (const path of ["../", "./../", "C:/dir", "/dir", "\\\\server", "./.private", ".git"])
      expect((await read({kind:"files",path})).ok).toBe(false)
    const { id: linked } = await store.createChat(project.id)
    await store.appendMessage(linked, { kind: "assistant_text", finalAnswer: true,
      text: "[linked](sample34.txt)", createdAt: Date.now(), _id: crypto.randomUUID() })
    const outputs = await (await read({kind:"files",view:"outputs",query:"Sample"})).json()
    expect(outputs.items.map((e:{path:string}) => e.path)).toEqual(["sample34.txt"])
    expect(outputs.items[0]).not.toHaveProperty("sources")
    expect(outputs.nextOffset).toBeNull()
    const download = {kind:"download",fileRef:outputs.items[0].fileRef}
    expect(await (await read(download)).text()).toBe("never sent")
    expect(await (await read(download,"other")).json()).toEqual({error:"INVALID_REFERENCE"})
    const expired = Date.now() + 16 * 60_000
    const clock = spyOn(Date, "now").mockReturnValue(expired)
    try {
      expect(await (await read(download)).json()).toEqual({error:"EXPIRED_REFERENCE"})
    } finally { clock.mockRestore() }
    await rm(join(dir,"sample34.txt"))
    expect(await (await read(download)).json()).toEqual({error:"FILE_UNAVAILABLE"})
    expect(browseInput.safeParse({kind:"files",offset:-1}).success).toBe(false)
    expect(browseInput.safeParse({kind:"messages",conversationId:id,workspaceId:project.id}).success).toBe(false)
  } finally {
    await app.stop()
    await rm(root,{recursive:true,force:true})
  }
})
