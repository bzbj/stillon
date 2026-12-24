import { test, expect, spyOn } from "bun:test"
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { createHash } from "node:crypto"
import { CodexTransportManager } from "./codex-transport"
import { startStillOnServer } from "./server"
import { delegationInstructions } from "./schedule-tools"
import type { HarnessTurn } from "./harness-types"

test("no default workspace instructions without an explicit target", () => {
  expect(delegationInstructions()).toBe("")
  const files = delegationInstructions("source:workspace")
  expect(files).toContain("download_file")
  expect(files).not.toMatch(/sha-?256/i)
})

test("owner tools delegate through two workspaces and verify a file without local setup", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "delegate-"))
  const env = new Map<string, NodeJS.ProcessEnv>()
  const sessions = spyOn(CodexTransportManager.prototype, "startSession").mockImplementation(async (args) => {
    env.set(args.cwd, args.applicationEnvironment!)
    return "fixture"
  })
  const finish: (() => void)[] = []
  const turns = spyOn(CodexTransportManager.prototype, "startTurn").mockImplementation(
    async ({ content }): Promise<HarnessTurn> => {
      if (content.startsWith("fail launch")) throw new Error("fixture launch failure")
      const end = Promise.withResolvers<void>()
      const result = "turn-" + finish.length
      finish.push(() => end.resolve())
      async function* stream() {
        await end.promise
        yield {
          type: "transcript" as const,
          entry: {
            kind: "result" as const,
            subtype: "success" as const,
            _id: crypto.randomUUID(),
            createdAt: Date.now(),
            durationMs: 1,
            isError: false,
            result,
          },
        }
      }
      return {
        provider: "codex",
        stream: stream(),
        interrupt: async () => end.resolve(),
        close: () => end.resolve(),
      }
    },
  )
  const title = spyOn(CodexTransportManager.prototype, "generateStructured").mockRejectedValue(
    new Error("offline"),
  )
  const app = await startStillOnServer({
    port: 0,
    discoveryHome: root,
    dataDir: path.join(root, "data"),
    connect: { origin: "http://127.0.0.1:1" },
    codexModelDiscovery: {
      discover: async () => {
        throw Error("offline")
      },
    },
  })
  const origin = "http://127.0.0.1:" + app.port
  const socket = new WebSocket("ws://127.0.0.1:" + app.port + "/ws", { headers: { Origin: origin } } as any)
  const workspace = async (name: string) => {
    const dir = path.join(root, name)
    await mkdir(dir)
    return app.store.openProject(dir, name)
  }
  try {
    const a = await workspace("A")
    if (socket.readyState !== 1)
      await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve()
        socket.onerror = () => reject(Error("ws"))
      })
    const accepted = new Promise<void>((resolve, reject) => {
      socket.onmessage = (e) => {
        const msg = JSON.parse(String(e.data))
        if (msg.id === "owner") msg.type === "ack" ? resolve() : reject(Error(msg.message))
      }
    })
    socket.send(
      JSON.stringify({
        v: 1,
        id: "owner",
        type: "command",
        command: { type: "chat.send", provider: "codex", projectId: a.id, content: "test" },
      }),
    )
    await accepted
    const b = await workspace("B"),
      c = await workspace("C")
    async function rawCall(from: string, name: string, args: unknown = {}) {
      const config = env.get(path.join(root, from))!
      const response = await fetch(new URL("/call", config.STILLON_SCHEDULE_URL!), {
        method: "POST",
        headers: { Authorization: "Bearer " + config.STILLON_SCHEDULE_TOKEN },
        body: JSON.stringify({ name, arguments: args }),
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.error)
      return data
    }
    async function call(from:string,name:string,args:unknown={}){
      if(name!=="submit_task"||from!=="A")return rawCall(from,name,args)
      const pending=rawCall(from,name,args)
      const route=origin+"/api/chats/"+owner+"/workspace-dispatch"
      for(let i=0;i<120;i++){
        const state=await Promise.race([pending.then(()=>true,()=>true),Bun.sleep(5).then(()=>false)])
        if(state)break
        const {proposal}=await (await fetch(route)).json()
        if(!proposal)continue
        expect(proposal.text).toBe((args as {text:string}).text)
        const confirm=()=>fetch(route,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify({proposal:proposal.id,allow:true})})
        expect((await confirm()).ok).toBe(true)
        expect((await confirm()).status).toBe(409)
        break
      }
      return pending
    }
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
    const { StreamableHTTPClientTransport } = await import(
      "@modelcontextprotocol/sdk/client/streamableHttp.js"
    )
    const config = env.get(path.join(root, "A"))!
    const client = new Client({ name: "workspace-test", version: "1.0" })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(config.STILLON_SCHEDULE_URL!), {
        requestInit: { headers: { Authorization: "Bearer " + config.STILLON_SCHEDULE_TOKEN } },
      }),
    )
    try {
      const names = (await client.listTools()).tools.map(t => t.name)
      expect(names).toContain("submit_task")
      expect(await rawCall("A", "help")).toEqual(names)
      await expect(rawCall("A", "help", { tool: "unknown" })).rejects.toThrow("Tool unavailable")
      const prompt = turns.mock.calls[0]![0].content
      expect(prompt).toBe("test")
      expect(names).toContain("set_schedule")
      const help = Bun.spawn([process.execPath, path.resolve(import.meta.dir, "../../bin/stillon"), "schedule", "help", "submit_task"],
        { env: config, stdout: "pipe", stderr: "pipe", stdin: "ignore" })
      const info = await new Response(help.stdout).json()
      expect(await help.exited).toBe(0)
      expect(info.name).toBe("submit_task")
      expect(info.inputSchema).toBeDefined()
      expect((await client.callTool({ name: "list_workspaces", arguments: {} })).isError).not.toBe(true)
    } finally {
      await client.close()
    }
    const submit = (from: string, workspaceId: string, requestId = crypto.randomUUID()) =>
      call(from, "submit_task", {
        workspaceId,
        text: "test",
        provider: "codex",
        requestId,
      })
    expect((await call("A", "list_workspaces")).some((w: any) => w.id === c.id)).toBe(true)
    const owner=app.store.listChatsByProject(a.id)[0]!.id
    const inbox=origin+"/api/chats/"+owner+"/task-deliveries"
    const cards=async()=>await (await fetch(inbox)).json()
    const task = await call("A","submit_task",{workspaceId:b.id,text:"test",provider:"codex",requestId:crypto.randomUUID(),followUp:"notify"})
    expect(task.delivery).toBe("async")
    expect((await call("A", "get_task", { taskId: task.taskId })).state).toBe("running")
    const [listed] = await call("A","list_conversations",{workspaceId:b.id})
    expect(listed.runId).toBeTruthy()
    const selected = {workspaceId:b.id,conversationId:listed.id}
    expect((await call("A","read_messages",selected)).messages.length).toBeGreaterThan(0)
    await expect(call("A","read_messages",{...selected,workspaceId:c.id})).rejects.toThrow("NOT_FOUND")
    const {operationId} = await call("A","new_operation_id",{})
    await expect(call("A","cancel_run",{...selected,operationId,runId:"stale"})).rejects.toThrow("CONTROL_UNAVAILABLE")
    await expect(submit("B", c.id)).rejects.toThrow("Onward")
    await expect(call("B","list_workspaces")).rejects.toThrow("Onward")
    const child = await submit("A", c.id)
    await expect(submit("C", a.id)).rejects.toThrow("Onward")
    await expect(call("C", "list_schedules")).rejects.toThrow()
    await writeFile(path.join(root, "C", "report.md"), "result")
    const { entries } = await call("A", "list_files", { workspaceId: c.id })
    const file = { workspaceId: c.id, fileRef: entries[0].fileRef, name: "report.md" }
    await expect(call("A", "download_file", { ...file, sha256: "0".repeat(64) })).rejects.toThrow(
      "verification",
    )
    const sha256 = createHash("sha256").update("result").digest("hex")
    expect((await call("A", "download_file", { ...file, sha256 })).sha256).toBe(sha256)
    expect(await readFile(path.join(root, "A", "report.md"), "utf8")).toBe("result")
    await expect(call("A", "download_file", file)).rejects.toThrow()
    const d = await workspace("D"),
      e = await workspace("E")
    await submit("A", d.id)
    await expect(submit("D", e.id)).rejects.toThrow("Onward")
    await submit("A", e.id)
    const other = await workspace("other")
    await expect(submit("A", other.id)).rejects.toThrow("concurrency")
    const command = (command: object) =>
      new Promise<void>((resolve, reject) => {
        const id = crypto.randomUUID()
        socket.onmessage = (e) => {
          const message = JSON.parse(String(e.data))
          if (message.id === id) message.type === "ack" ? resolve() : reject(Error(message.message))
        }
        socket.send(JSON.stringify({ v: 1, id, type: "command", command }))
      })
    const status = (taskId: string, waitSeconds = 0) => call("A", "get_task", { taskId, waitSeconds })
    await command({ type: "chat.cancel", chatId: app.store.listChatsByProject(c.id)[0]!.id })
    expect((await call("A", "get_task", { taskId: child.taskId })).state).toBe("cancelled")
    const chatId = app.store.listChatsByProject(b.id)[0]!.id
    const followUp = () => command({ type: "chat.send", chatId, content: "update" })
    const sourceInfo = async () => (await (await fetch(origin+"/api/chats/"+chatId+"/workspace-dispatch")).json()).origins
    expect(await sourceInfo()).toEqual([{message:expect.any(String),label:"A",url:"/chat/"+owner}])
    await command({type:"message.enqueue",chatId,content:"private instruction"})
    expect(await status(task.taskId)).toMatchObject({state:"cancelled",takenOver:true,text:""})
    await followUp()
    const firstExtra = finish.length
    for (const index of [1, firstExtra]) {
      const count = finish.length
      finish[index]!()
      for (let i = 0; i < 200 && finish.length === count; i++) await Bun.sleep(5)
      expect(finish.length).toBe(count + 1)
      expect((await status(task.taskId)).state).toBe("cancelled")
    }
    finish[firstExtra + 1]!()
    const completed = await status(task.taskId, 2)
    expect(completed.state).toBe("cancelled")
    for(let i=0;i<80 && (await cards()).find((c:any)=>c.taskId===task.taskId)?.delivery!=="received";i++)await Bun.sleep(20)
    expect((await cards()).find((c:any)=>c.taskId===task.taskId)).toMatchObject({delivery:"received",mode:"notify",text:completed.text})
    expect(completed.text).toBe("")
    expect(await sourceInfo()).toHaveLength(1)
    await expect(call("A","submit_task",{workspaceId:b.id,requestId:crypto.randomUUID(),
      text:"stale continuation",continueTaskId:task.taskId})).rejects.toThrow("took over")
    await Bun.sleep(80)
    await followUp()
    expect(await status(task.taskId)).toEqual(completed)
    finish.at(-1)!()
    // A persisted result can precede coordinator teardown. Retry only the
    // explicit busy response and keep one request ID for this follow-up.
    const resume = async () => {
      const requestId = crypto.randomUUID()
      const deadline = Date.now() + 2000
      for (;;) {
        try {
          return await submit("A", b.id, requestId)
        } catch (error) {
          if (!(error instanceof Error) || error.message !== "CONVERSATION_BUSY" || Date.now() >= deadline)
            throw error
          await Bun.sleep(10)
        }
      }
    }
    const next = await resume()
    expect(next.taskId).not.toBe(task.taskId)
    expect((await status(next.taskId)).conversationUrl).not.toBe(completed.conversationUrl)
    expect(await status(task.taskId)).toEqual(completed)
    await expect(submit("A", b.id)).rejects.toThrow("BUSY")
    finish.at(-1)!()
    expect((await status(next.taskId,2)).state).toBe("completed")
    const separate = await call("A","submit_task",{
      workspaceId:b.id, text:"independent", provider:"codex", requestId:crypto.randomUUID(), newConversation:true,
    })
    expect((await status(separate.taskId)).conversationUrl).not.toBe(completed.conversationUrl)
    const links = await call("A","list_delegations",{})
    expect(links.filter((l:any)=>l.workspaceId===b.id).map((l:any)=>l.turns)).toEqual([1,1,1])
    finish.at(-1)!()
    await status(separate.taskId,2)
    const historic = await app.store.createChat(b.id)
    const direct = await call("A","submit_task",{workspaceId:b.id,conversationId:historic.id,requestId:crypto.randomUUID(),provider:"codex",text:"continue"})
    expect((await status(direct.taskId)).conversationUrl.endsWith("/"+historic.id)).toBe(true)
    const active = (await call("A","list_conversations",{workspaceId:b.id})).find((row:any)=>row.id===historic.id)
    const stop = {workspaceId:b.id,conversationId:historic.id,runId:active.runId,...await call("A","new_operation_id",{})}
    expect((await call("A","cancel_run",stop)).status).toBe("cancelled")
    expect((await call("A","cancel_run",stop)).status).toBe("cancelled")
    expect((await status(direct.taskId,2)).state).toBe("cancelled")
    const failure = await submit("A", other.id)
    const failedChat = app.store.listChatsByProject(other.id)[0]!.id
    await command({ type: "chat.send", chatId: failedChat, content: "fail launch" })
    finish.at(-1)!()
    expect(await status(failure.taskId, 2)).toMatchObject({state:"cancelled",takenOver:true})
    await Bun.sleep(100)
    await expect(call("B", "list_workspaces")).rejects.toThrow("workspace access")
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")
    await writeFile(path.join(root, "data", "agent-token"), token, { mode: 0o600 })
    const external = await fetch(origin + "/api/agent/v1/tasks", {
      method: "POST",
      headers: { Origin: origin, Authorization: "Bearer " + token },
      body: JSON.stringify({
        workspaceId: other.id,
        text: "test",
        provider: "codex",
        requestId: crypto.randomUUID(),
      }),
    })
    expect(external.status).toBe(202)
    await expect(call("other", "list_workspaces")).rejects.toThrow("workspace access")
    const asyncTask=async()=>await call("A","submit_task",{workspaceId:b.id,newConversation:true,text:"review",provider:"codex",requestId:crypto.randomUUID(),followUp:"resume"})
    const cancelled=await asyncTask()
    expect(cancelled.followUp).toBe("resume")
    const stopResponse=await fetch(inbox,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify({action:"stop",taskId:cancelled.taskId})})
    expect(stopResponse.status).toBe(200)
    finish.at(-1)!()
    await status(cancelled.taskId,2)
    const review=await asyncTask()
    finish.at(-1)!()
    await status(review.taskId,2)
    const before=finish.length
    finish[0]!()
    for(let i=0;i<100 && finish.length===before;i++)await Bun.sleep(20)
    expect((await cards())[0]).toMatchObject({delivery:"started",taskId:review.taskId})
    expect(finish.length).toBe(before+1)
    expect(turns.mock.calls.at(-1)![0].permissionMode).toBe("read-only")
    finish.at(-1)!()
    await Bun.sleep(100)
    expect(finish.length).toBe(before+1)
    const parent=await app.store.createChat(a.id)
    const route=origin+"/api/chats/"+parent.id+"/workspace-dispatch"
    const payload={workspaceId:c.id,label:"This computer · C",requestId:crypto.randomUUID(),text:"user selected"}
    const dispatch=(body:object)=>fetch(route,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)})
    expect((await dispatch({...payload,label:"wrong"})).status).toBe(409)
    const sent=await (await dispatch(payload)).json()
    expect(sent.taskId).toBeTruthy()
    expect(await (await dispatch(payload)).json()).toEqual(sent)
    expect((await dispatch({...payload,text:"changed"})).status).toBe(409)
    const otherPayload={...payload,workspaceId:e.id,label:"This computer · E",requestId:crypto.randomUUID()}
    const result="turn-"+(finish.length-1)
    finish.at(-1)!()
    for(let i=0;i<120 && !(await (await fetch(route)).json()).cards[0]?.receivedAt;i++)await Bun.sleep(20)
    expect((await (await fetch(route)).json()).cards[0]?.text).toBe(result)
    const stopped=await (await dispatch(otherPayload)).json()
    const action=(action:string)=>fetch(route.replace("workspace-dispatch","task-deliveries"),{
      method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify({action,taskId:stopped.taskId})
    })
    expect(stopped.taskId).toBeTruthy()
    expect((await action("dismiss")).status).toBe(409)
    expect((await action("cancel")).ok).toBe(true)
    for(let i=0;i<120 && (await (await fetch(route)).json()).cards[0]?.state!=="cancelled";i++)await Bun.sleep(20)
    expect((await action("dismiss")).ok).toBe(true)
    expect((await action("dismiss")).ok).toBe(true)
    const after=await (await fetch(route)).json()
    expect(after.cards.map((c:any)=>c.taskId)).toEqual([sent.taskId])
    expect(after.links).toEqual([])
    await command({type:"chat.send",chatId:parent.id,content:"explain this",provider:"codex"})
    expect(turns.mock.calls.at(-1)![0].content).toBe("explain this")
    expect((await rawCall("A","list_delegations",{includeContext:true})).replies).toContain(result)
    finish.at(-1)!()

    // @ sends a real source turn. Only that owner conversation can use the grant.
    const session = await app.store.createChat(a.id)
    const sessionRoute = origin+"/api/chats/"+session.id+"/workspace-dispatch"
    const grant = {...payload, session:true, provider:"codex", requestId:crypto.randomUUID(), text:"send the findings above"}
    const select = (body:object) => fetch(sessionRoute,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)})
    const baseline = finish.length
    expect((await select({...grant,label:"wrong"})).status).toBe(409)
    expect(await (await select(grant)).json()).toEqual({chatId:session.id})
    expect((await select(grant)).ok).toBe(true)
    expect((await select({...grant,text:"changed"})).status).toBe(409)
    expect(finish.length).toBe(baseline+1)
    expect(turns.mock.calls.at(-1)![0].content).toContain("send the findings above")
    expect(turns.mock.calls.at(-1)![0].content).toContain("self-contained")
    const sessionTask = {workspaceId:c.id,requestId:crypto.randomUUID(),text:"Save comparison and index it",followUp:"notify"}
    await expect(rawCall("A","submit_task",{...sessionTask,workspaceId:e.id})).rejects.toThrow()
    await expect(rawCall("A","submit_task",{...sessionTask,hostId:"a".repeat(32)})).rejects.toThrow()
    await expect(rawCall("A","submit_task",{...sessionTask,conversationId:parent.id})).rejects.toThrow()
    await expect(rawCall("A","list_conversations",{workspaceId:e.id})).rejects.toThrow()
    await expect(rawCall("A","list_files",{workspaceId:e.id})).rejects.toThrow()
    await expect(rawCall("A","submit_task",{...sessionTask,continueTaskId:sent.taskId})).rejects.toThrow()
    const receipt = await rawCall("A","submit_task",sessionTask)
    expect(receipt).toMatchObject({delivery:"async",followUp:"interpret"})
    expect(turns.mock.calls.at(-1)![0].content).toContain(sessionTask.text)
    expect(turns.mock.calls.at(-1)![0].content).not.toContain(grant.text)
    await expect(rawCall("C","submit_task",{...sessionTask,workspaceId:e.id})).rejects.toThrow()
    finish[baseline]!()
    await Bun.sleep(100)
    await command({type:"chat.send",chatId:session.id,content:"While waiting, another question",provider:"codex"})
    expect(turns.mock.calls.at(-1)![0].content).toBe("While waiting, another question")
    finish[baseline+1]!()
    await Bun.sleep(100)
    expect(finish.length).toBe(baseline+3)
    finish[baseline+2]!()
    for(let i=0;i<150 && finish.length===baseline+3;i++)await Bun.sleep(20)
    expect(finish.length).toBe(baseline+4)
    const reviewTurn = turns.mock.calls.at(-1)![0]
    expect(reviewTurn.permissionMode).toBe("read-only")
    expect(reviewTurn.content).toContain(sessionTask.text)
    expect(reviewTurn.content).toContain("turn-"+(baseline+1))
    expect(reviewTurn.content).not.toContain("<stillon-workspaces>")
    expect((await (await fetch(sessionRoute)).json()).cards[0]).toMatchObject({state:"completed",mode:"interpret"})
    finish.at(-1)!()
    await Bun.sleep(100)
    expect(finish.length).toBe(baseline+4)
    await command({type:"chat.send",chatId:session.id,content:"follow up",provider:"codex"})
    expect(turns.mock.calls.at(-1)![0].content).toBe("follow up")
    expect((await rawCall("A","list_delegations",{includeContext:true})).grant.workspaceId).toBe(c.id)
    finish.at(-1)!()
    await Bun.sleep(50)
    // Only another explicit picker action changes the grant. An old retry cannot undo it.
    const replacement = {...otherPayload,session:true,provider:"codex"}
    // A completed turn can still be draining on Windows. Retry only that
    // explicit busy response with the original idempotency key.
    const deadline = Date.now() + 5000
    for (;;) {
      const response = await select(replacement)
      if (response.ok) break
      expect(response.status).toBe(409)
      expect((await response.json()).error).toBe("Workspace is busy. Try again later.")
      expect(Date.now()).toBeLessThan(deadline)
      await Bun.sleep(25)
    }
    expect((await select(grant)).ok).toBe(true)
    await expect(rawCall("A","submit_task",{...sessionTask,requestId:crypto.randomUUID()})).rejects.toThrow()
    expect(turns.mock.calls.at(-1)![0].content).toContain(e.id)
    finish.at(-1)!()
    await Bun.sleep(50)
    const isolated = await app.store.createChat(a.id)
    await command({type:"chat.send",chatId:isolated.id,content:"@C",provider:"codex"})
    expect(turns.mock.calls.at(-1)![0].content).toBe("@C")
    finish.at(-1)!()
  } finally {
    socket.close()
    await app.stop()
    sessions.mockRestore()
    turns.mockRestore()
    title.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
}, 60000)
