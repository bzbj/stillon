import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TaskFollowups } from "./task-followup"
import { WorkspaceEvents } from "./workspace-events"
import type { AgentCoordinator } from "./agent"
import type { EventStore } from "./event-store"

test("receipt survives restart, late notices are harmless, revoked review is never run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "follow-"))
  const parent = "parent"
  const task = crypto.randomUUID()
  const source = { projectId: "source", provider: "codex" }
  const store = { getChat: () => source, requireChat: () => source, getProject: () => true } as unknown as EventStore
  let reviews = 0,
    reads = 0,
    busy = true
  const agent = {
    canContinueDelegation: () => !busy,
    reviewDelivery: () => {
      reviews++
    },
  } as unknown as AgentCoordinator
  let events = new WorkspaceEvents(dir)
  const open = () =>
    new TaskFollowups(
      events,
      store,
      agent,
      async () => {
        reads++
        if (!busy) return new Response(null, { status: 403 })
        return Response.json({ chat: "child", state: "completed", text: "review", questions: [] })
      },
      () => true,
    )
  let follow = open()
  const sent = { changes: [], received: [] }
  const notify = (revision: number) =>
    follow.receive("a", sent, {
      watch: [],
      recorded: [],
      notices: [{ task, revision, state: "completed", pending: false }],
    })
  try {
    events.planDelegation(parent, "b:w", "req", "new", "target")
    follow.plan(parent, "req", "resume", "origin")
    events.recordDelegation(parent, "req", "b:w:" + task, "/chat/child")
    events.db.exec(
      "INSERT INTO event(workspace,chat,message,type,time,runId) VALUES('source','parent','done','run.completed',1,'origin')",
    )
    const legacy = crypto.randomUUID()
    events.planDelegation(parent, ":old", "legacy", "new", "old")
    events.recordDelegation(parent, "legacy", legacy, "/chat/old")
    expect(follow.tracked(parent, legacy)).toBe(false)
    await expect(follow.control("other", { action: "dismiss", taskId: legacy })).rejects.toThrow()
    await follow.control(parent, { action: "dismiss", taskId: legacy })
    notify(8)
    await follow.stop()
    events.close()
    expect(() => follow.idle(parent)).not.toThrow()
    events = new WorkspaceEvents(dir)
    follow = open()
    expect(follow.tracked(parent, legacy)).toBe(true)
    expect(follow.beat("a").received).toEqual([{ task, revision: 8 }])
    follow.schedule()
    for (let i = 0; i < 100 && follow.cards(parent)[0]?.delivery !== "ready"; i++) await Bun.sleep(10)
    expect(follow.cards(parent)[0]?.delivery).toBe("ready")
    notify(7)
    notify(8)
    await Bun.sleep(80)
    expect(reads).toBe(1)
    busy = false
    follow.idle(parent)
    for (let i = 0; i < 100 && follow.cards(parent)[0]?.delivery !== "check"; i++) await Bun.sleep(10)
    expect(follow.cards(parent)[0]?.delivery).toBe("check")
    expect(reads).toBe(2)
    expect(reviews).toBe(0)
  } finally {
    await follow.stop()
    events.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a structured answer continues the task, a human takeover survives restart and a late remote watch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "takeover-"))
  const store = {
    getChat: () => ({projectId:"dest"}), getProject: () => true, getQueuedMessages: () => [],
    getAsyncQuestionResponse: () => ({status:"delivered"}),
    async *iterateMessages() {},
  } as unknown as EventStore
  let events = new WorkspaceEvents(dir)
  const open = () => new TaskFollowups(events, store, {} as AgentCoordinator, async () => { throw Error("unused") }, () => true)
  let follow = open()
  try {
    events.db.exec(`
      INSERT INTO event(workspace,chat,message,type,time,runId) VALUES
        ('dest','b','prompt','message.received',1,'root'),
        ('dest','b','question','input.required',2,'root'),
        ('dest','b','done','run.completed',3,'root')`)
    follow.question("b","key","question")
    follow.queuedAnswer("b","key","answer")
    events.startQueuedTurn("b","answer","response")
    expect(events.chain("b","root")).toEqual(["root","response"])
    expect(events.progress("dest","b","root",[]).last).toBeNull()
    follow.userInstruction("b","response")
    await follow.stop()
    events.close()
    events = new WorkspaceEvents(dir)
    follow = open()
    events.db.exec("INSERT INTO event(workspace,chat,message,type,time,runId) VALUES('dest','b','late','run.completed',4,'response')")
    follow.receive("device",{changes:[],received:[]},{watch:[{task:"t",chat:"b",run:"root",workspace:"dest"}],recorded:[],notices:[]})
    expect(events.origins("b")).toEqual([{message:"prompt",parent:null}])
    expect(await follow.read("dest","b","root")).toEqual({chat:"b",state:"cancelled",takenOver:true,text:"",questions:[]})
    for (let i=0;i<100 && !follow.beat("device").changes.length;i++) await Bun.sleep(10)
    expect(follow.beat("device").changes[0]).toMatchObject({task:"t",state:"cancelled",pending:false})
    expect(events.progress("dest","b","new-run",[]).takenOver).toBeUndefined()
  } finally {
    await follow.stop()
    events.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test("a remote takeover closes the task without importing private content or starting a review", async () => {
  const dir = mkdtempSync(join(tmpdir(),"takeover-return-"))
  const events = new WorkspaceEvents(dir)
  const source = {projectId:"a", provider:"codex"}
  const store = {getChat:()=>source,requireChat:()=>source,getProject:()=>true} as unknown as EventStore
  let reviews=0
  const agent = {canContinueDelegation:()=>true,reviewDelivery:()=>{reviews++}} as unknown as AgentCoordinator
  const follow = new TaskFollowups(events,store,agent, async()=>Response.json({
    chat:"child",state:"completed",takenOver:true,text:"private content",questions:[],
  }),()=>true)
  try {
    events.planDelegation("parent","host:b","request","new","B")
    follow.plan("parent","request","interpret","root")
    events.recordDelegation("parent","request","host:b:t",null)
    follow.connection("owner",true)
    follow.accepted("parent","request",true)
    for(let i=0;i<100 && follow.cards("parent")[0]?.delivery!=="received";i++) await Bun.sleep(10)
    expect(follow.cards("parent")[0]).toMatchObject({delivery:"received",state:"cancelled",takenOver:true,text:""})
    expect(follow.context("parent")).toBe("")
    expect(reviews).toBe(0)
    expect(events.planDelegation("parent","host:b","next","auto","B")).toBeNull()
  } finally {
    await follow.stop()
    events.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test("a lost reply cannot postpone a reconnect or cause a duplicate interpretation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "follow-reconnect-"))
  const events = new WorkspaceEvents(dir)
  const source = { projectId: "a", provider: "codex" }
  const store = { getChat: () => source, requireChat: () => source, getProject: () => true } as unknown as EventStore
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<Response>()
  let reviews = 0, reads = 0
  const agent = {
    canContinueDelegation: () => true,
    reviewDelivery: () => { reviews++ },
  } as unknown as AgentCoordinator
  const follow = new TaskFollowups(events, store, agent, async () => {
    if (++reads === 1) {
      started.resolve()
      return pending.promise
    }
    return Response.json({ chat: "child", state: "completed", text: "done", questions: [] })
  }, () => true)
  try {
    events.planDelegation("parent", "host:b", "request", "new", "B")
    follow.plan("parent", "request", "interpret", "root")
    events.recordDelegation("parent", "request", "host:b:t", null)
    follow.connection("owner", true)
    follow.accepted("parent", "request", true)
    await started.promise
    follow.connection("owner", false)
    follow.connection("owner", true)
    pending.resolve(new Response(null, { status: 503 }))
    for (let i = 0; i < 100 && !reviews; i++) await Bun.sleep(10)
    expect(reviews).toBe(1)
    follow.connection("owner", false)
    follow.connection("owner", true)
    await Bun.sleep(100)
    expect(follow.cards("parent")[0].delivery).toBe("started")
    expect(reviews).toBe(1)
  } finally {
    pending.resolve(new Response(null, { status: 503 }))
    await follow.stop()
    events.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("native prompts stay at the worker, including legacy snapshots and manual answer attempts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "native-prompt-"))
  const events = new WorkspaceEvents(dir)
  const store = {
    getChat: () => ({ projectId: "dest" }), requireChat: () => ({ projectId: "dest" }),
    getProject: () => true, getQueuedMessages: () => [],
    async *iterateMessages() { throw Error("No native prompt lookup") },
  } as unknown as EventStore
  const prompt = { messageId: "popup", clarification: 1, questions: [{ title: "Private choice" }] }
  const legacy = { chat: "b", state: "running", text: "", questions: [prompt] }
  const calls: unknown[] = []
  const follow = new TaskFollowups(events, store, {} as AgentCoordinator, async input => {
    calls.push(input.operation)
    return Response.json(legacy)
  }, () => true)
  try {
    events.record("dest","b",{
      _id:"popup",createdAt:2,kind:"tool_call",tool:{toolKind:"ask_user_question"},
    } as Parameters<WorkspaceEvents["record"]>[2], "root")
    expect(events.page("dest",0).events).toHaveLength(0)
    expect(await follow.read("dest","b","root")).toEqual({ chat:"b",state:"running",text:"",questions:[] })
    const taskId = "h:dest:" + crypto.randomUUID()
    events.planDelegation("a","h:dest","req","new","worker")
    follow.plan("a","req","interpret","turn")
    events.recordDelegation("a","req",taskId,"/chat/b")
    events.db.query("UPDATE follow_intent SET snapshot=?").run(JSON.stringify(legacy))
    expect(follow.cards("a")[0]?.questions).toEqual([])
    await expect(follow.control("a", { action:"answer",taskId,messageId:"popup",
      values:["no"],operationId:Date.now()+"-"+crypto.randomUUID() })).rejects.toThrow("Question unavailable")
    expect(calls).toEqual(["follow"])
    const asyncItem = { ...prompt, async:true, messageId:"async" }
    events.db.query("UPDATE follow_intent SET snapshot=?").run(JSON.stringify({...legacy,questions:[prompt,asyncItem]}))
    expect(follow.cards("a")[0]?.questions.map(q => q.messageId)).toEqual(["async"])
  } finally {
    await follow.stop()
    events.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
