import { expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import type { EventStore } from "./event-store"
import type { AgentCoordinator } from "./agent"
import type { WorkspaceSelection } from "./workspace-selection"
import { WorkspaceEvents } from "./workspace-events"
import { resultAllowed, ResultInbox } from "./result-inbox"
import { TaskResults } from "./task-results"
import { digest } from "./workspace-packet"

test("only the original live selection with file access can fetch owned or shared results", () => {
  const check=(scope:string,hostId?:string,browse?:boolean,shared?:boolean,request="original") =>
    resultAllowed({session:()=>({scope,request}),grant:()=>({hostId,browse,shared,workspaceId:"project"})} as unknown as WorkspaceSelection,
      "parent",(hostId??"")+":project","original")
  expect(check("local")).toBe(true)
  const remote="a".repeat(64)
  for(const shared of [true,false]){
    expect(check(remote,"host",true,shared)).toBe(true)
    expect(check(remote,"host",true,shared,"replacement")).toBe(false)
    expect(check(remote,"host",false,shared)).toBe(false)
    expect(check("local","host",true,shared)).toBe(false)
  }
  expect(check("remote","host",true,true)).toBe(false)
  expect(check("local",undefined,true,true)).toBe(false)
  expect(check("remote")).toBe(false)
})

test("an immutable batch survives restart and can only be fetched for its completed run", async () => {
  const dir=await mkdtemp(path.join(tmpdir(),"test-offer-"))
  const root=path.join(dir,"project")
  await mkdir(root)
  const events=new WorkspaceEvents(dir)
  const store={dataDir:dir,getProject:()=>({id:"p",localPath:root}),getChat:()=>({projectId:"p"}),getQueuedMessages:()=>[]} as unknown as EventStore
  const context={chain:["p"],resultGrant:"scope"}
  let active=false
  const agent={workspaceContext:()=>active?context:undefined,getActiveRunId:()=>"r"} as unknown as AgentCoordinator
  let results=new TaskResults(store,events,agent)
  try {
    const paths=["样本.v1.txt","empty.txt"]
    await writeFile(path.join(root,paths[0]!),"first")
    await writeFile(path.join(root,paths[1]!),"")
    await expect(results.publish("c",{paths})).rejects.toThrow("RESULT_NOT_REQUESTED")
    active=true
    await expect(results.publish("c",{paths,recipient:"other"})).rejects.toThrow()
    await results.publish("c",{paths})
    await results.publish("c",{paths})
    await writeFile(path.join(root,paths[0]!),"edited")
    await expect(results.publish("c",{paths})).rejects.toThrow("RESULT_ALREADY_PUBLISHED")
    expect(results.read("p","c","r","scope").status).toBe(404)
    active=false
    results.close()
    results=new TaskResults(store,events,agent)
    events.db.exec("INSERT INTO event(workspace,chat,message,type,time,runId) VALUES('p','c','m','run.completed',1,'r')")
    expect((await results.read("p","c","r","scope").json())[0].sha256).toBe(digest(Buffer.from("first")))
    expect(await results.read("p","c","r","scope",0).text()).toBe("first")
    expect(await results.read("p","c","r","scope",1).text()).toBe("")
    expect(results.read("p","c","r","other",0).status).toBe(404)
    expect(results.read("p","c","r","scope",2).status).toBe(404)
    expect(results.read("p","c","next","scope",0).status).toBe(404)
    events.db.exec("INSERT INTO task_takeover VALUES('c','r')")
    expect(results.read("p","c","r","scope",0).status).toBe(404)
    events.db.exec("DELETE FROM task_takeover")
    results.close()
    const db=new Database(path.join(dir,"task-results.sqlite"))
    db.exec("UPDATE batch SET expires=0")
    db.close()
    results=new TaskResults(store,events,agent)
    expect(results.read("p","c","r","scope").status).toBe(404)
  } finally {
    results.close()
    events.db.close()
    await rm(dir,{recursive:true,force:true})
  }
})

test("partial receipts survive retries, corruption, name conflicts and revocation without replaying the task",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"test-return-"))
  const db=new Database(":memory:")
  db.exec("CREATE TABLE workspace_reply(parent TEXT, request TEXT, dismissed INTEGER); INSERT INTO workspace_reply VALUES('a','b',0)")
  let inbox=new ResultInbox(db)
  db.exec("UPDATE workspace_reply SET resultGrant='selection'")
  const project={id:"source",localPath:dir}
  const row={parent:"a",request:"b",destination:":p",task:"task"}
  const data=["one","two"]
  const files=data.map(s=>({size:s.length,sha256:digest(Buffer.from(s)),name:"测".repeat(80)+".v1.md"}))
  const reads:number[]=[]
  let corrupt=true,allowed=true
  const endpoint=async(index?:number)=>{
    if(index===undefined) return Response.json(files)
    reads.push(index)
    return new Response(index===1 && corrupt ? "bad":data[index],{headers:{"x-stillon-file-size":"3","content-disposition":"attachment; filename=result"}})
  }
  const run=()=>inbox.receive(row,project,endpoint,()=>allowed)
  try {
    await run()
    const partial=inbox.receipts(row)
    expect(partial.resultFiles).toHaveLength(1)
    expect(partial.resultError).toContain("HASH_MISMATCH")
    inbox=new ResultInbox(db)
    corrupt=false
    await run()
    expect(reads).toEqual([0,1,1])
    const receipts=inbox.receipts(row).resultFiles!
    expect(receipts).toHaveLength(2)
    expect(inbox.receipts(row).resultError).toBeUndefined()
    await run()
    expect(reads).toEqual([0,1,1])
    expect(await readdir(path.join(dir,".stillon","uploads"))).toHaveLength(2)
    const saved=path.join(dir,receipts[0]!.path)
    await writeFile(saved,"own")
    await run()
    expect(inbox.receipts(row).resultError).toContain("DESTINATION_EXISTS")
    expect(await readFile(saved,"utf8")).toBe("own")
    allowed=false
    await run()
    expect(inbox.receipts(row).resultError).toContain("ACCESS_EXPIRED")
    expect(reads).toEqual([0,1,1])
  } finally {
    db.close()
    await rm(dir,{recursive:true,force:true})
  }
})
