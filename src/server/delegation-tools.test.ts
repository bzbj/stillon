import { test, expect, spyOn } from "bun:test"
import { verifyWorkspaceFiles } from "../../scripts/workspace-file-fixture"
import { persistProjectUpload } from "./uploads"
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises"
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

test("@ asks the source agent to compose the requested help for both owned and shared workspaces", () => {
  const target = { hostId: "a".repeat(32), workspaceId: "reports", label: "Computer · Reports" }
  const owned = delegationInstructions(undefined, target)
  const shared = delegationInstructions(undefined, { ...target, shared: true })
  for (const prompt of [owned, shared]) {
    expect(prompt).toContain("instructions to you")
    expect(prompt).toContain("Resolve references")
    expect(prompt).toContain("self-contained")
    expect(prompt).toContain("verbatim only")
    expect(prompt).toContain("submit_task")
    expect(prompt).not.toContain("approved exact text")
  }
  expect(shared).toContain("confirm your draft")
  expect(shared).toContain("Stop on rejection")
  expect(shared).toContain("get_task")
  expect(shared).toContain("For async delivery")
  expect(shared).not.toContain("without reconfirmation")
  expect(owned).toContain("without reconfirmation")
  expect(owned).toContain('followUp:"resume"')
  const active = { ...target, authorizedUntil:Date.now()+60000, browse:true }
  expect(delegationInstructions(undefined,active)).toContain("resultPaths")
  expect(delegationInstructions(undefined,active)).toContain("returnFiles:true")
  const full = delegationInstructions(undefined,{...active,shared:true})
  expect(full).toContain("resultPaths")
  expect(full).toContain("Shared workspace members may see")
  expect(full).toContain("File handoffs require automatic delivery")
  expect(delegationInstructions(undefined,{...active,shared:true,browse:false})).not.toContain("resultPaths")
  expect(delegationInstructions(undefined,{...target,shared:true,browse:true})).not.toContain("returnFiles:true")
  expect(delegationInstructions(undefined,{...active,browse:false})).not.toContain("returnFiles:true")
})

test("owner tools delegate through two workspaces and verify a file without local setup", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "delegate-"))
  const env = new Map<string, NodeJS.ProcessEnv>()
  const sessions = spyOn(CodexTransportManager.prototype, "startSession").mockImplementation(async (args) => {
    env.set(args.cwd, args.applicationEnvironment!)
    return "fixture"
  })
  const launchStarted = Promise.withResolvers<void>()
  const rejectLaunch = Promise.withResolvers<void>()
  const finish: (() => void)[] = []
  const turns = spyOn(CodexTransportManager.prototype, "startTurn").mockImplementation(
    async ({ content }): Promise<HarnessTurn> => {
      if (content.startsWith("fail launch")) {
        launchStarted.resolve()
        await rejectLaunch.promise
        throw new Error("fixture launch failure")
      }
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
    const b = await workspace("B"), c = await workspace("C")
    const owner = (await app.store.createChat(a.id)).id
    const endpoint = origin + "/api/chats/" + owner + "/workspace-dispatch"
    const pick = {select:true,workspaceId:b.id,requestId:crypto.randomUUID(),label:"This computer · B",collaboration:"local"}
    const choose = (body:object) => fetch(endpoint,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)})
    expect((await choose({...pick, text:"must not send"})).status).toBe(409)
    expect((await choose({...pick, model:"unused"})).status).toBe(409)
    expect((await choose(pick)).ok).toBe(true)
    expect((await choose(pick)).ok).toBe(true)
    expect((await choose({...pick,requestId:crypto.randomUUID(),workspaceId:c.id,label:"This computer · C"})).status).toBe(409)
    expect(finish).toHaveLength(0)
    const upload = (fileName:string) => persistProjectUpload({
      projectId:a.id,localPath:a.localPath,fileName,bytes:Buffer.from(fileName),
    })
    const quote = await upload("quote.csv"), memo = await upload("internal.txt")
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
        command: { type: "chat.send", provider: "codex", chatId: owner, content: "test",
          attachments:[quote,memo], workspaceRequestId:pick.requestId },
      }),
    )
    await accepted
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
    const call = rawCall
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
      expect(names).not.toContain("answer_question")
      expect(await rawCall("A", "help")).toEqual(names)
      await expect(rawCall("A", "help", { tool: "unknown" })).rejects.toThrow("Tool unavailable")
      const prompt = turns.mock.calls[0]![0].content
      expect(prompt).toStartWith("test\n<stillon-workspaces>")
      expect(prompt).toContain("attachmentIds")
      expect(prompt).toContain(quote.id)
      expect(prompt).toContain(memo.id)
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
    expect((await call("A", "list_workspaces")).map((w: any) => w.id)).toEqual([b.id])
    const inbox=origin+"/api/chats/"+owner+"/task-deliveries"
    const cards=async()=>await (await fetch(inbox)).json()
    const task = await call("A","submit_task",{workspaceId:b.id,text:"test",provider:"codex",requestId:crypto.randomUUID(),followUp:"notify"})
    expect(task.delivery).toBe("async")
    expect((await call("A", "get_task", { taskId: task.taskId })).state).toBe("running")
    const {conversations:[listed]} = await call("A","list_conversations",{workspaceId:b.id})
    expect(listed.runId).toBeTruthy()
    const selected = {workspaceId:b.id,conversationId:listed.id}
    const tool = {kind:"tool" as const,toolKind:"ask_user_question" as const,toolName:"AskUserQuestion",toolId:"private-prompt",
      input:{questions:[{question:"Private question"}]}}
    await app.store.appendMessage(listed.id, {kind:"tool_call",tool,_id:crypto.randomUUID(),createdAt:Date.now()})
    await app.store.appendMessage(listed.id, {kind:"tool_result",toolId:tool.toolId,content:"Private answer",_id:crypto.randomUUID(),createdAt:Date.now()})
    const history = await call("A","read_messages",selected)
    expect(history.messages.length).toBeGreaterThan(0)
    expect(JSON.stringify(history)).not.toContain("Private question")
    expect(JSON.stringify(history)).not.toContain("Private answer")
    await expect(call("A","read_messages",{...selected,workspaceId:c.id})).rejects.toThrow("user-selected")
    const {operationId} = await call("A","new_operation_id",{})
    await expect(call("A","cancel_run",{...selected,operationId,runId:"stale"})).rejects.toThrow("CONTROL_UNAVAILABLE")
    await expect(submit("B", c.id)).rejects.toThrow("Onward")
    await expect(call("B","list_workspaces")).rejects.toThrow("Onward")
    await expect(submit("A",c.id)).rejects.toThrow("user-selected")
    await expect(call("A","list_files",{workspaceId:c.id})).rejects.toThrow("user-selected")
    await writeFile(path.join(root, "B", "report.md"), "result")
    const { entries } = await call("A", "list_files", { workspaceId: b.id })
    const file = { workspaceId: b.id, fileRef: entries.find((e:any)=>e.name==="report.md").fileRef, name: "report.md" }
    await expect(call("A", "download_file", { ...file, sha256: "0".repeat(64) })).rejects.toThrow(
      "verification",
    )
    const sha256 = createHash("sha256").update("result").digest("hex")
    expect((await call("A", "download_file", { ...file, sha256 })).sha256).toBe(sha256)
    expect(await readFile(path.join(root, "A", "report.md"), "utf8")).toBe("result")
    await expect(call("A", "download_file", file)).rejects.toThrow()
    const log = (await (await fetch(endpoint)).json()).activity
    expect(log.map((a:any)=>a.summary)).toEqual(expect.arrayContaining(["Listed files","Read messages","Copied file · report.md"]))
    expect(log.every((a:any)=>a.label==="This computer · B")).toBe(true)
    expect(JSON.stringify(log)).not.toContain(file.fileRef)
    await verifyWorkspaceFiles(b.localPath, a.localPath, (name, args) =>
      call("A", name, { workspaceId: b.id, ...args }))
    const e = await workspace("E"), other = await workspace("other")
    const independent = () => call("A","submit_task",{workspaceId:b.id,newConversation:true,text:"parallel",provider:"codex",requestId:crypto.randomUUID()})
    // A text-only request must not consume (or publish) the uploads. Select
    // just the quote for the next task, and never accept a path or another ID.
    const selectedFile = { workspaceId:b.id, newConversation:true, text:"Check the quote",
      provider:"codex", requestId:crypto.randomUUID(), attachmentIds:[quote.id] }
    expect(task.attachments).toBeUndefined()
    const received = path.join(b.localPath,".stillon","uploads")
    expect(await readdir(received).catch(() => [])).toEqual([])
    for (const attachmentIds of [[crypto.randomUUID()],[memo.absolutePath],[quote.id,quote.id]]) {
      await expect(call("A","submit_task",{...selectedFile,attachmentIds})).rejects.toThrow()
    }
    const child = await call("A","submit_task",selectedFile)
    expect(child.attachments).toEqual(["quote.csv"])
    expect(child.verifiedFiles).toBe(1)
    expect(await call("A","submit_task",selectedFile)).toMatchObject({taskId:child.taskId,verifiedFiles:1})
    await expect(call("A","submit_task",{...selectedFile,attachmentIds:[memo.id]})).rejects.toThrow()
    expect(await readdir(received)).toEqual(["quote.csv"])
    expect(await readFile(path.join(received,"quote.csv"),"utf8")).toBe("quote.csv")
    expect((await cards()).find((card:any)=>card.taskId===child.taskId).files).toEqual(["quote.csv"])
    await writeFile(memo.absolutePath,"changed")
    await expect(call("A","submit_task",{...selectedFile,requestId:crypto.randomUUID(),
      attachmentIds:[memo.id]})).rejects.toThrow("changed")
    await independent()
    await independent()
    await expect(independent()).rejects.toThrow("concurrency")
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
    await command({ type: "chat.cancel", chatId: (await status(child.taskId)).conversationUrl.split("/").at(-1) })
    expect((await call("A", "get_task", { taskId: child.taskId })).state).toBe("cancelled")
    const chatId = listed.id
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
    expect((await cards()).find((c:any)=>c.taskId===task.taskId)).toMatchObject({delivery:"received",mode:"interpret",text:completed.text})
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
          return await call("A","submit_task",{workspaceId:b.id, newConversation:true, text:"test",provider:"codex",requestId})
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
    expect(links.filter((l:any)=>l.workspaceId===b.id).map((l:any)=>l.turns)).toEqual([1,1,1,1,1,1])
    finish.at(-1)!()
    await status(separate.taskId,2)
    const historic = await app.store.createChat(b.id)
    await expect(call("A","submit_task",{workspaceId:b.id,conversationId:historic.id,requestId:crypto.randomUUID(),provider:"codex",text:"continue"})).rejects.toThrow("delegated threads")
    const direct = await independent()
    const directChat = (await status(direct.taskId)).conversationUrl.split("/").at(-1)
    const active = (await call("A","list_conversations",{workspaceId:b.id})).conversations.find((row:any)=>row.id===directChat)
    const stop = {workspaceId:b.id,conversationId:directChat,runId:active.runId,...await call("A","new_operation_id",{})}
    expect((await call("A","cancel_run",stop)).status).toBe("cancelled")
    expect((await call("A","cancel_run",stop)).status).toBe("cancelled")
    expect((await status(direct.taskId,2)).state).toBe("cancelled")
    const failure = await independent()
    const failedChat = (await status(failure.taskId)).conversationUrl.split("/").at(-1)
    await command({ type: "chat.send", chatId: failedChat, content: "fail launch" })
    finish.at(-1)!()
    expect(await status(failure.taskId, 2)).toMatchObject({state:"cancelled",takenOver:true})
    // Task cancellation can precede the takeover turn's launch. Test both
    // states deterministically without assuming a fixed startup time.
    await launchStarted.promise
    try {
      expect(await call("B", "list_workspaces")).toEqual([])
      await expect(call("B", "list_files", { workspaceId: a.id })).rejects.toThrow("workspace access")
    } finally {
      rejectLaunch.resolve()
    }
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

    // User-generated uploads are unrelated to locally prepared results. The
    // owner approves the exact snapshot and optional return in one prompt.
    const handoff={workspaceId:b.id,text:"Package handoff",provider:"codex",newConversation:true,
      resultPaths:["release/交接.一.txt"],returnFiles:true,requestId:crypto.randomUUID()}
    await expect(call("A","submit_task",{...handoff,attachmentIds:[quote.id]})).rejects.toThrow("Choose")
    await expect(call("A","submit_task",handoff)).rejects.toThrow("File preparation failed")
    await mkdir(path.join(a.localPath,"release"))
    const sourceFile=path.join(a.localPath,handoff.resultPaths[0]!)
    await writeFile(sourceFile,"frozen")
    const waitProposal=async()=>{
      for(let i=0;i<100;i++){
        const {proposal}=await (await fetch(endpoint)).json()
        if(proposal)return proposal
        await Bun.sleep(10)
      }
      throw Error("No handoff approval")
    }
    const denied=call("A","submit_task",{...handoff,requestId:crypto.randomUUID()})
    const rejected=await waitProposal()
    expect((await choose({proposal:rejected.id,allow:false})).ok).toBe(true)
    await expect(denied).rejects.toThrow("Nothing was sent")
    expect(await readdir(received)).not.toContain("交接.一.txt")
    const sending=call("A","submit_task",handoff)
    const proposal=await waitProposal()
    expect(proposal.label).toBe("This computer · B")
    expect(proposal.scope).toContain("release/交接.一.txt")
    expect(proposal.scope).toContain("6 bytes")
    expect(proposal.scope).toContain("return up to 10 MiB")
    expect(proposal.text).toBe(handoff.text)
    expect((await choose({proposal:rejected.id,allow:true})).status).toBe(409)
    await writeFile(sourceFile,"edited")
    expect((await choose({proposal:proposal.id,allow:true})).ok).toBe(true)
    const sentPackage=await sending
    expect(sentPackage.attachments).toEqual(["交接.一.txt"])
    expect(sentPackage.verifiedFiles).toBe(1)
    expect(await readFile(path.join(received,"交接.一.txt"),"utf8")).toBe("frozen")
    finish.at(-1)!()
    await status(sentPackage.taskId,2)

    const asyncTask=async()=>await call("A","submit_task",{workspaceId:b.id,newConversation:true,text:"review",provider:"codex",requestId:crypto.randomUUID(),followUp:"resume"})
    const cancelled=await asyncTask()
    expect(cancelled.followUp).toBe("interpret")
    const stopResponse=await fetch(inbox,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify({action:"stop",taskId:cancelled.taskId})})
    expect(stopResponse.status).toBe(200)
    finish.at(-1)!()
    await status(cancelled.taskId,2)
    const review=await asyncTask()
    finish.at(-1)!()
    await status(review.taskId,2)
    for (const card of await cards()) {
      if (card.canCancel && card.taskId !== review.taskId)
        await fetch(inbox,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify({action:"stop",taskId:card.taskId})})
    }
    expect((await choose({disconnect:pick.requestId})).ok).toBe(true)
    expect((await choose(pick)).status).toBe(409)
    await expect(call("A","list_files",{workspaceId:b.id})).rejects.toThrow("workspace access")
    await expect(submit("A", b.id)).rejects.toThrow("workspace access")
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
    const connection = async () => (await (await fetch(sessionRoute)).json()).connection
    expect(await connection()).toBeUndefined()
    const baseline = finish.length
    expect((await select({...grant,label:"wrong"})).status).toBe(409)
    expect(await (await select(grant)).json()).toEqual({chatId:session.id})
    expect((await select(grant)).ok).toBe(true)
    expect((await select({...grant,text:"changed"})).status).toBe(409)
    expect(await connection()).toEqual({requestId:grant.requestId,name:"C",machine:"This computer"})
    expect((await select({disconnect:crypto.randomUUID()})).status).toBe(409)
    expect(finish.length).toBe(baseline+1)
    expect(turns.mock.calls.at(-1)![0].content).toStartWith(grant.text + "\n<stillon-workspaces>")
    expect(turns.mock.calls.at(-1)![0].content).toContain(grant.label)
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
    expect(turns.mock.calls.at(-1)![0].content).toStartWith("While waiting, another question\n<stillon-workspaces>")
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
    const followUpPrompt = turns.mock.calls.at(-1)![0].content
    expect(followUpPrompt).toStartWith("follow up\n<stillon-workspaces>")
    expect(followUpPrompt).toContain(c.id)
    expect(followUpPrompt).toContain("without repeating @")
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
    expect((await select({disconnect:grant.requestId})).status).toBe(409)
    expect(await connection()).toEqual({requestId:replacement.requestId,name:"E",machine:"This computer"})
    expect((await select({disconnect:replacement.requestId})).ok).toBe(true)
    expect((await select({disconnect:replacement.requestId})).ok).toBe(true)
    expect((await select(grant)).ok).toBe(true)
    expect((await select(replacement)).ok).toBe(true)
    expect(await connection()).toBeUndefined()
    await command({type:"chat.send",chatId:session.id,content:"local only",provider:"codex"})
    expect(turns.mock.calls.at(-1)![0].content).toBe("local only")
    expect((await rawCall("A","list_delegations",{includeContext:true})).grant).toBeUndefined()
    finish.at(-1)!()
    const isolated = await app.store.createChat(a.id)
    await command({type:"chat.send",chatId:isolated.id,content:"@C",provider:"codex"})
    expect(turns.mock.calls.at(-1)![0].content).toBe("@C")
    expect(await rawCall("A","list_workspaces")).toEqual([])
    for (const name of ["list_files","read_messages","list_conversations","submit_task","download_file","get_task","cancel_run"])
      await expect(rawCall("A",name,{workspaceId:c.id})).rejects.toThrow("workspace access")
    finish.at(-1)!()
  } finally {
    socket.close()
    rejectLaunch.resolve()
    await app.stop()
    sessions.mockRestore()
    turns.mockRestore()
    title.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
}, 60000)
