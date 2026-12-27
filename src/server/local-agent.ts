import { AttachmentRejection, withTransferredFiles } from "./workspace-files"
import type { Transfer } from "./workspace-packet"
import { workspaceCatalog } from "./workspace-description"
import { conversationId, controlInput, controlCommand, messagesInput, listInput } from "./conversation-api"
import type { RemoteOperations } from "./connect/operations"
import { historyEntry, historyPage, historyQuery } from "./task-history"
import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { readFile, lstat } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import type { EventStore } from "./event-store"
import type { AgentCoordinator } from "./agent"
import { DelegationBusyError, type Delegation } from "./delegation"
import type { WorkspaceEvents } from "./workspace-events"
import type { PreviewFiles } from "./preview-files"
import { agentFiles, reply } from "./agent-files"

const input = z
  .object({
    conversationId: conversationId.optional(),
    continueTaskId: z.string().uuid().optional(),
    requestId: z.string().uuid(),
    workspaceId: z.string().min(1).max(256),
    text: z.string().trim().min(1).max(12000),
    provider: z.enum(["codex", "claude"]).optional(),
  })
  .strict()
const digest = (value: string) => createHash("sha256").update(value).digest()

async function authenticate(req: Request, dir: string) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get("authorization") ?? "")?.[1]
  if (!token) return
  const file = path.join(dir, "agent-token")
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 64 || (process.platform !== "win32" && info.mode & 0o077)) return
    const secret = (await readFile(file, "utf8")).trim()
    if (timingSafeEqual(digest(secret), digest(token))) return digest(token).toString("hex")
  } catch {
    /* No local grant. */
  }
}

export async function localAgent(
  req: Request,
  url: URL,
  store: EventStore,
  agent: AgentCoordinator,
  events: WorkspaceEvents,
  files: PreviewFiles,
  receipts: RemoteOperations,
) {
  const caller = await authenticate(req, store.dataDir)
  if (!caller) return reply({ error: "AUTH_REQUIRED" }, 401)
  // A separate opt-in belongs to this token only. Rotation invalidates it.
  const marker = path.join(store.dataDir, "agent-token.conversations")
  let conversations = false
  if (url.pathname.endsWith("/tasks") && req.method === "POST" ||
      /\/(conversations|messages|control)$/.test(url.pathname)) {
    try {
      const info = await lstat(marker)
      conversations = info.isFile() && info.size <= 66 && (process.platform === "win32" || !(info.mode & 0o077))
        && (await readFile(marker,"utf8")).trim() === caller
    } catch { /* Absent or unreadable means no history access. */ }
  }
  return agentOperation(req, url, store, agent, events, files, receipts, caller, conversations)
}

export async function agentOperation(
  req: Request,
  url: URL,
  store: EventStore,
  agent: AgentCoordinator,
  events: WorkspaceEvents,
  files: PreviewFiles,
  receipts: RemoteOperations,
  caller: string,
  conversations: boolean,
  parent?: { chat: string; resultGrant?:string; context: Delegation; valid: () => boolean },
  transfer?: Transfer,
) {
  const route = url.pathname.slice("/api/agent/v1/".length)
  if (req.method === "GET" && route === "workspaces")
    return reply(workspaceCatalog(store))
  if (req.method === "GET" && (route === "files" || route === "download"))
    return agentFiles(
      req,
      url,
      store,
      files,
      url.searchParams.get("workspaceId") ?? "",
      caller,
      route === "download",
    )
  if (req.method === "GET" && (route === "conversations" || route === "messages")) {
    if (!conversations) return reply({error:"CONVERSATION_ACCESS_REQUIRED"},403)
    const args = Object.fromEntries(url.searchParams)
    const parsed = (route === "messages" ? messagesInput : listInput).safeParse(args)
    if (!parsed.success || Object.keys(args).length !== url.searchParams.size)
      return reply({error:"INVALID_QUERY"},400)
    const {workspaceId} = parsed.data
    if (!store.getProject(workspaceId)) return reply({error:"WORKSPACE_NOT_FOUND"},404)
    if (route === "conversations")
      return reply(store.listChatsByProject(workspaceId).map(({id,title,provider,updatedAt}) =>
        ({id,title,provider,updatedAt,runId:agent.getActiveRunId(id)})))
    const chat = store.getChat(args.conversationId!)
    if (!chat || chat.archivedAt || chat.projectId !== workspaceId) return reply({error:"NOT_FOUND"},404)
    return reply(args.before ? await store.getMessagesPageBefore(chat.id,args.before,20)
      : await store.getRecentMessagesPage(chat.id,20,256*1024))
  }
  if (req.method === "POST" && route === "control") {
    if (!conversations) return reply({error:"CONVERSATION_ACCESS_REQUIRED"},403)
    if (Number(req.headers.get("content-length") ?? Infinity)>65536) return reply({error:"BODY_TOO_LARGE"},413)
    const parsed = controlInput.safeParse(await req.json().catch(()=>null))
    if (!parsed.success) return reply({error:"INVALID_CONTROL"},400)
    if (parent && !parent.valid()) return reply({error:"DELEGATION_ENDED"},403)
    const {operationId:id,workspaceId,conversationId} = parsed.data
    const chat = store.getChat(conversationId)
    if (!store.getProject(workspaceId) || !chat || chat.archivedAt || chat.projectId !== workspaceId)
      return reply({error:"NOT_FOUND"},404)
    const command = controlCommand(parsed.data)
    const owner = JSON.stringify(["agent",caller,workspaceId])
    try {
      const prior = receipts.begin(owner,id,command)
      if (prior) return prior.type === "ack" ? reply(prior.result)
        : reply({error:prior.type==="error" ? prior.message : "UNAVAILABLE"},409)
    } catch { return reply({error:"INVALID_OR_CONFLICTING_OPERATION"},409) }
    try {
      let status = "cancelled"
      if (command.type==="chat.cancel") {
        if (agent.getActiveRunId(chat.id)!==command.runId) throw new Error("Stale run")
        await agent.cancel(chat.id,{runId:command.runId})
      } else {
        agent.restrictScheduleAccess(chat.id)
        status = (await agent.answerConversationQuestion(command,id)).status
      }
      const result = {operationId:id,status}
      receipts.finish(owner,{v:1,type:"ack",id,result})
      return reply(result)
    } catch {
      receipts.finish(owner,{v:1,type:"error",id,message:"CONTROL_UNAVAILABLE"})
      return reply({error:"CONTROL_UNAVAILABLE"},409)
    }
  }
  if (req.method === "GET" && route === "tasks") {
    const query = historyQuery(url.searchParams)
    if (!query) return reply({ error: "INVALID_HISTORY_QUERY" }, 400)
    if (!store.getProject(query.workspaceId)) return reply({ error: "WORKSPACE_NOT_FOUND" }, 404)
    const { rows, nextCursor } = historyPage(events.history(caller, query), query.limit)
    const items = rows.flatMap(row => {
      const chat = store.getChat(row.chat)
      if (!chat || chat.archivedAt || chat.projectId !== query.workspaceId) return []
      const pending = store.getQueuedMessages(row.chat).map(message => message.id)
      const { last } = events.progress(query.workspaceId, row.chat, row.run, pending)
      return [historyEntry(row, url.origin, last?.type)]
    })
    return reply({ items, nextCursor })
  }
  if (req.method === "POST" && route === "tasks") {
    if (Number(req.headers.get("content-length") ?? Infinity) > 65536)
      return reply({ error: "BODY_TOO_LARGE" }, 413)
    const parsed = input.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return reply({ error: "INVALID_TASK" }, 400)
    if (parent && !parent.valid()) return reply({error:"DELEGATION_ENDED"},403)
    const { workspaceId, requestId, text, provider, continueTaskId } = parsed.data
    if (!store.getProject(workspaceId)) return reply({ error: "WORKSPACE_NOT_FOUND" }, 404)
    const selected = parsed.data.conversationId
    if (selected && !conversations) return reply({error:"CONVERSATION_ACCESS_REQUIRED"},403)
    if (selected && continueTaskId) return reply({error:"INVALID_TASK"},400)
    const id = randomUUID()
    const fingerprint = digest(JSON.stringify([workspaceId, text, provider, ...(transfer?[transfer.files]:[]), ...(parent?.resultGrant ? [{resultGrant:parent.resultGrant}] : []), ...(selected ? [{conversationId:selected}] : continueTaskId ? [continueTaskId] : [])])).toString("hex")
    const task = events.reserveTask(caller, id, requestId, workspaceId, fingerprint)
    if (task.fingerprint !== fingerprint) return reply({ error: "TASK_REQUEST_CONFLICT" }, 409)
    let chatId: string | undefined
    if (task.id === id && (selected || continueTaskId)) {
      const prior = continueTaskId && events.taskResult(caller, continueTaskId, chat => store.getQueuedMessages(chat).map(m => m.id))
      const chat = selected ? store.getChat(selected) : prior && prior.workspace === workspaceId ? store.getChat(prior.chat) : null
      if (!chat || chat.archivedAt || chat.projectId !== workspaceId || (prior && prior.takenOver)) {
        events.releaseUnstartedTask(id)
        return reply({ error: "CONVERSATION_UNAVAILABLE" }, 409)
      }
      if (provider && chat.provider && provider !== chat.provider) {
        events.releaseUnstartedTask(id)
        return reply({ error: "PROVIDER_MISMATCH" }, 409)
      }
      if ((prior && !prior.last?.type.startsWith("run.")) || !agent.canContinueDelegation(chat.id)) {
        events.releaseUnstartedTask(id)
        return reply({ error: "CONVERSATION_BUSY" }, 409)
      }
      chatId = chat.id
    }
    if (task.id === id) {
      try {
        const command = { type: "chat.send" as const, projectId: workspaceId, content: text, provider, chatId, ...(chatId ? { requireIdle: true } : {}) }
        if (transfer && !parent) throw Error("ATTACHMENTS_REQUIRE_OWNER")
        const sent = parent
          ? transfer ? await withTransferredFiles(store.getProject(workspaceId)!,transfer,
              ()=>parent.valid() && !!store.getProject(workspaceId),
              attachments=>agent.delegate(parent.chat,parent.context,{...command,attachments},parent.resultGrant))
            : await agent.delegate(parent.chat, parent.context, command,parent.resultGrant)
          : await agent.send(command)
        if (!("runId" in sent) || !sent.runId) return reply({ error: "TASK_SUBMIT_UNCONFIRMED" }, 409)
        events.acceptTask(id, sent.chatId, sent.runId, !!transfer)
        if (parent) events.inboxChanged(sent.chatId)
      } catch (error) {
        if (error instanceof AttachmentRejection) {
          events.releaseUnstartedTask(id)
          return reply({error:error.code},409)
        }
        if (error instanceof DelegationBusyError) {
          events.releaseUnstartedTask(id)
          return reply({ error: error.message }, 429)
        }
        return reply({ error: "TASK_SUBMIT_UNCONFIRMED" }, 409)
      }
    } else if (!task.run) return reply({ error: "TASK_SUBMIT_UNCONFIRMED" }, 409)
    const accepted = events.taskResult(caller, task.id, () => [])
    return reply({ taskId: task.id, ...(parent && accepted ? { conversationUrl: "/chat/" + encodeURIComponent(accepted.chat) } : {}),
      ...(transfer && events.filesVerified(task.id) ? {verifiedFiles:1} : {}) }, 202)
  }
  if (req.method === "GET" && route.startsWith("tasks/")) {
    const taskId = route.slice(6)
    const task = events.taskResult(caller, taskId, chat => store.getQueuedMessages(chat).map(message => message.id))
    if (!task || store.getChat(task.chat)?.projectId !== task.workspace)
      return reply({ error: "TASK_NOT_FOUND" }, 404)
    const detail = { taskId, conversationUrl: url.origin + "/chat/" + encodeURIComponent(task.chat) }
    const last = task.last
    if (!last?.type.startsWith("run."))
      return reply({ ...detail, state: last?.type === "input.required" ? "input_required" : "running" })
    const state = last.type.slice(4)
    if (state === "cancelled") return reply({ ...detail, state, text: "", takenOver:task.takenOver })
    return reply({...detail,state,text:await taskText(store,task.chat,last,task.answer)})
  }
  return reply({ error: "NOT_FOUND" }, 404)
}

// Resolve on the host. Only the task's answer leaves this device, even
// when newer conversations have pushed it many pages back.
export async function taskText(store:EventStore, chat:string, last:{type:string;message:string}, answerId:string|null) {
  if (last.type === "run.cancelled") return ""
  let page = await store.getRecentMessagesPage(chat, 20, 256 * 1024)
  let answer: string | undefined, summary: string | undefined
  while (true) {
    for (const m of page.messages) {
      if (m._id === answerId && m.kind === "assistant_text") answer = m.text
      if (m._id === last.message && m.kind === "result") summary = m.result ?? ""
    }
    if (!page.olderCursor || (summary !== undefined && (!answerId || answer !== undefined))) break
    page = await store.getMessagesPageBefore(chat, page.olderCursor, 20)
  }
  return last.type === "run.completed" ? answer || summary || "" : summary || answer || ""
}
