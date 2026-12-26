import { z } from "zod"
import type { browseInput } from "./conversation-api"
import type { ChatHistoryPage } from "../shared/types"
import type { EventStore } from "./event-store"
import type { AgentCoordinator } from "./agent"
import type { PreviewFiles } from "./preview-files"
import { agentFiles, reply } from "./agent-files"

export function conversationHistory(page: ChatHistoryPage) {
  const prompts = new Set(page.messages.flatMap(entry =>
    entry.kind === "tool_call" && entry.tool.toolKind === "ask_user_question" ? [entry.tool.toolId] : []))
  if (!prompts.size) return page
  return { ...page, messages: page.messages.filter(entry =>
    !(entry.kind === "tool_call" && prompts.has(entry.tool.toolId)) &&
    !(entry.kind === "tool_result" && prompts.has(entry.toolId))) }
}

export function conversationSummary(store: EventStore, agent: AgentCoordinator, projectId: string, id: string) {
  const chat = store.getChat(id)
  if (!chat || chat.projectId !== projectId || chat.archivedAt) return
  return {id, title:chat.title, provider:chat.provider, updatedAt:chat.updatedAt, runId:agent.getActiveRunId(id)}
}

const messageBudget = 64 * 1024
// The transcript pager keeps a single large entry or tool pair intact. In
// that case split the JSON on the executor so the reader can request more.
function messagePage(page: ChatHistoryPage, part = 0) {
  const { messages, ...meta } = conversationHistory(page)
  const serialized = JSON.stringify(messages)
  if (Buffer.byteLength(serialized) < messageBudget - 1024)
    return part ? reply({error:"INVALID_PART"},400) : reply({messages,...meta})
  const chars = 10_000
  const start = part * chars
  if (start >= serialized.length) return reply({error:"INVALID_PART"},400)
  return reply({...meta, messages:[], messagesJsonPart:serialized.slice(start,start+chars),
    part, nextPart:start+chars < serialized.length ? part+1 : null})
}

// Both in-process delegation and the signed Connect endpoint use this reader.
// Authorization is checked by the caller before and after the read.
export async function browseWorkspace(req: Request, input: z.infer<typeof browseInput>, projectId: string,
  store: EventStore, agent: AgentCoordinator, files: PreviewFiles, caller: string) {
  if (!store.getProject(projectId)) return reply({error:"WORKSPACE_NOT_FOUND"},404)
  if (input.kind === "conversations") {
    const offset = input.offset ?? 0
    const query = input.query?.toLowerCase()
    const matches = store.listChatsByProject(projectId)
      .filter(c => !query || c.title?.toLowerCase().includes(query))
    const conversations = matches.slice(offset,offset+10).map(c => conversationSummary(store,agent,projectId,c.id))
    return reply({ conversations, nextOffset:offset+10 < matches.length ? offset+10 : null })
  }
  if (input.kind === "messages") {
    const id = input.conversationId
    if (!conversationSummary(store,agent,projectId,id)) return reply({error:"NOT_FOUND"},404)
    const page = input.before ? await store.getMessagesPageBefore(id,input.before,10,messageBudget-1024)
      : await store.getRecentMessagesPage(id,10,messageBudget-1024)
    if (!conversationSummary(store,agent,projectId,id)) return reply({error:"NOT_FOUND"},404)
    return messagePage(page,input.part)
  }
  const url = new URL(req.url)
  url.search = ""
  if (input.kind === "download") url.searchParams.set("fileRef",input.fileRef)
  else {
    url.searchParams.set("path",input.path ?? "")
    url.searchParams.set("view",input.view ?? "tree")
  }
  return agentFiles(req,url,store,files,projectId,caller,input.kind === "download",
    input.kind === "files" ? {offset:input.offset ?? 0,query:input.query} : undefined)
}
