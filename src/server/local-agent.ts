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
) {
  const caller = await authenticate(req, store.dataDir)
  if (!caller) return reply({ error: "AUTH_REQUIRED" }, 401)
  return agentOperation(req, url, store, agent, events, files, caller)
}

export async function agentOperation(
  req: Request,
  url: URL,
  store: EventStore,
  agent: AgentCoordinator,
  events: WorkspaceEvents,
  files: PreviewFiles,
  caller: string,
  parent?: { chat: string; context: Delegation },
) {
  const route = url.pathname.slice("/api/agent/v1/".length)
  if (req.method === "GET" && route === "workspaces")
    return reply(store.listProjects().map((p) => ({ id: p.id, title: p.sidebarTitle || p.title })))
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
    const { workspaceId, requestId, text, provider, continueTaskId } = parsed.data
    if (!store.getProject(workspaceId)) return reply({ error: "WORKSPACE_NOT_FOUND" }, 404)
    const id = randomUUID()
    const fingerprint = digest(JSON.stringify([workspaceId, text, provider, ...(continueTaskId ? [continueTaskId] : [])])).toString("hex")
    const task = events.reserveTask(caller, id, requestId, workspaceId, fingerprint)
    if (task.fingerprint !== fingerprint) return reply({ error: "TASK_REQUEST_CONFLICT" }, 409)
    let chatId: string | undefined
    if (task.id === id && continueTaskId) {
      const prior = events.taskResult(caller, continueTaskId, chat => store.getQueuedMessages(chat).map(m => m.id))
      const chat = prior && prior.workspace === workspaceId ? store.getChat(prior.chat) : null
      if (!chat || chat.archivedAt || chat.projectId !== workspaceId || !prior) {
        events.releaseUnstartedTask(id)
        return reply({ error: "CONVERSATION_UNAVAILABLE" }, 409)
      }
      if (provider && chat.provider && provider !== chat.provider) {
        events.releaseUnstartedTask(id)
        return reply({ error: "PROVIDER_MISMATCH" }, 409)
      }
      if (!prior.last?.type.startsWith("run.") || !agent.canContinueDelegation(chat.id)) {
        events.releaseUnstartedTask(id)
        return reply({ error: "CONVERSATION_BUSY" }, 409)
      }
      chatId = chat.id
    }
    if (task.id === id) {
      try {
        const command = { type: "chat.send" as const, projectId: workspaceId, content: text, provider, chatId, ...(chatId ? { requireIdle: true } : {}) }
        const sent = parent
          ? await agent.delegate(parent.chat, parent.context, command)
          : await agent.send(command)
        if (!("runId" in sent) || !sent.runId) return reply({ error: "TASK_SUBMIT_UNCONFIRMED" }, 409)
        events.acceptTask(id, sent.chatId, sent.runId)
      } catch (error) {
        if (error instanceof DelegationBusyError) {
          events.releaseUnstartedTask(id)
          return reply({ error: error.message }, 429)
        }
        return reply({ error: "TASK_SUBMIT_UNCONFIRMED" }, 409)
      }
    } else if (!task.run) return reply({ error: "TASK_SUBMIT_UNCONFIRMED" }, 409)
    const accepted = events.taskResult(caller, task.id, () => [])
    return reply({ taskId: task.id, ...(parent && accepted ? { conversationUrl: "/chat/" + encodeURIComponent(accepted.chat) } : {}) }, 202)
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
    if (state === "cancelled") return reply({ ...detail, state, text: "" })
    let page = await store.getRecentMessagesPage(task.chat, 20, 256 * 1024)
    let answer: string | undefined, summary: string | undefined
    while (true) {
      for (const m of page.messages) {
        if (m._id === task.answer && m.kind === "assistant_text") answer = m.text
        if (m._id === last.message && m.kind === "result") summary = m.result ?? ""
      }
      if (!page.olderCursor || (summary !== undefined && (!task.answer || answer !== undefined))) break
      page = await store.getMessagesPageBefore(task.chat, page.olderCursor, 20)
    }
    return reply({
      ...detail,
      state,
      text: state === "completed" ? answer || summary || "" : summary || answer || "",
    })
  }
  return reply({ error: "NOT_FOUND" }, 404)
}
