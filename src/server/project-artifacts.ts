import path from "node:path"
import { realpath, stat, readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { artifactKind } from "../shared/file-prominence"
import { fileRenderer } from "../shared/file-renderers"
import { DEFAULT_ARTIFACT_LIMIT, MAX_ARTIFACT_LIMIT, type ProjectArtifact, type ProjectArtifactsResponse, type OutputSource } from "../shared/project-artifacts"
import { isHiddenTreePath } from "../shared/project-tree"
import type { EventStore } from "./event-store"
import { isWithinPreviewDirectory } from "./preview-browser"
import { createIgnoreFilter, mapInBatches } from "./project-tree"
import { outputLinks } from "./output-links"
import { atomicJson } from "./updater/files"

type Delivery = { messageId: string; deliveredAt: number; paths: string[] }
type Index = {
  revision: string
  end: number
  deliveries: Delivery[]
  pending?: Delivery
  explicit?: boolean
}

// Derived data only. Rebuild lazily on restart or history rewrite, then consume
// only appended transcript bytes. Never retain message text or tool arguments.
const indexes = new WeakMap<EventStore, Map<string, Index>>()

async function history(store: EventStore, projectId: string, root: string, chatId: string, signal: AbortSignal) {
  let cache = indexes.get(store)
  if (!cache) indexes.set(store, cache = new Map())
  const previous = cache.get(chatId)
  const checkpoint = await store.transcriptCheckpoint(chatId)
  const reuse = previous && previous.end >= 0 && previous.revision === checkpoint.revision && previous.end <= checkpoint.end
  if (reuse && previous.end === checkpoint.end) return previous.deliveries
  const next: Index = reuse ? { ...previous, ...checkpoint, deliveries: previous.deliveries.slice() }
    : { ...checkpoint, deliveries: [] }
  const range = { start: reuse ? previous.end : 0, end: checkpoint.end }
  for await (const entry of store.iterateMessages(chatId, range)) {
    signal.throwIfAborted()
    if (entry.kind === "assistant_text") {
      next.pending = undefined
      if (entry.hidden || entry.asyncQuestion) continue
      const paths = [...outputLinks(entry.text, projectId, root)]
      const delivery = { paths, messageId: entry._id, deliveredAt: entry.createdAt }
      if (entry.finalAnswer) {
        next.explicit = true
        if (paths.length) next.deliveries.push(delivery)
      } else if (paths.length) next.pending = delivery
    } else if (entry.kind === "tool_call" || entry.kind === "tool_summary" || entry.kind === "tool_result") {
      next.pending = undefined
    } else if (entry.kind === "result" || entry.kind === "user_prompt" || entry.kind === "interrupted" || entry.kind === "context_cleared") {
      if (entry.kind === "result" && entry.subtype === "success" && !entry.isError && !next.explicit && next.pending)
        next.deliveries.push(next.pending)
      next.pending = undefined
      next.explicit = false
    }
  }
  if (store.getChat(chatId)?.projectId !== projectId) return []
  if (cache.get(chatId) === previous) cache.set(chatId, next)
  return next.deliveries
}

function exclusion(store: EventStore, project: string, relative: string) {
  const key = createHash("sha256").update(JSON.stringify([project, relative])).digest("hex")
  return path.join(store.dataDir, "output-exclusions", key + ".json")
}

// A removal hides all deliveries up to the time of removal. A later delivery
// reappears automatically. The original file and transcript stay intact.
export async function removeOutput(req: Request, store: EventStore, projectId: string) {
  if (!store.getProject(projectId)) return new Response(null, { status: 404 })
  if (Number(req.headers.get("content-length") ?? Infinity) > 16384) return new Response(null, { status: 413 })
  const body = await req.json().catch(() => null)
  if (typeof body?.path !== "string" || !body.path || isHiddenTreePath(body.path) || path.isAbsolute(body.path))
    return new Response(null, { status: 400 })
  await atomicJson(exclusion(store, projectId, body.path), Date.now())
  return new Response(null, { status: 204 })
}

async function inspect(root: string, relative: string, ignored: ReturnType<typeof createIgnoreFilter>) {
  let parent = ""
  const parts = relative.split("/")
  for (const [index, segment] of parts.entries()) {
    const leaf = index === parts.length - 1
    const name = leaf ? segment : segment + "/"
    if ((await ignored(parent, [name])).has(name)) return
    const candidate = path.join(root, parent, segment)
    try {
      const actual = await realpath(candidate)
      if (!isWithinPreviewDirectory(root, actual)) return
      const canonical = path.relative(root, actual).split(path.sep).join("/")
      if (isHiddenTreePath(canonical) || canonical !== [...parts.slice(0, index + 1)].join("/")) return
      if (leaf) {
        const info = await stat(actual)
        if (info.isFile()) return { size: info.size, mtimeMs: info.mtimeMs }
      }
      parent = canonical
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { missing: true, size: 0, mtimeMs: 0 }
      return
    }
  }
}
export async function handleProjectArtifacts(req: Request, url: URL, store: EventStore, page?: {offset:number;query?:string}) {
  const match = /^\/api\/projects\/([^/]+)\/artifacts$/.exec(url.pathname)
  if (!match) return
  const respond = (body: ProjectArtifactsResponse | { error: string }, status = 200, extra?: Record<string, string>) => {
    const options = { status, headers: {
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Type": "application/json", ...extra,
    } }
    return req.method === "HEAD" ? new Response(null, options) : Response.json(body, options)
  }
  if (req.method !== "GET" && req.method !== "HEAD") return respond({ error: "Method not allowed" }, 405, { Allow: "GET, HEAD" })
  let id: string
  try { id = decodeURIComponent(match[1]!) } catch { return respond({ error: "Invalid workspace ID" }, 400) }
  const project = store.getProject(id)
  if (!project || project.deletedAt) return respond({ error: "Workspace not found" }, 404)
  const raw = url.searchParams.get("limit")
  const limit = page ? 30 : raw && /^\d+$/.test(raw) ? Math.max(1, Math.min(Number(raw), MAX_ARTIFACT_LIMIT)) : DEFAULT_ARTIFACT_LIMIT
  if (req.method === "HEAD") return respond({ items: [], partial: false })
  const chatId = url.searchParams.get("chatId")
  if (chatId !== null && store.getChat(chatId)?.projectId !== id) return respond({ error: "Conversation not found" }, 404)
  const chats = [...store.state.chatsById.values()].filter(chat =>
    chat.projectId === id && !chat.deletedAt && (!chatId || chatId === chat.id))
  let partial = false
  const byPath = new Map<string, OutputSource[]>()
  for (const chat of chats) {
    req.signal.throwIfAborted()
    try {
      const entries = await history(store, id, project.localPath, chat.id, req.signal)
      for (const entry of entries) {
        const source = { chatId: chat.id, title: chat.title, messageId: entry.messageId, deliveredAt: entry.deliveredAt }
        for (const relative of entry.paths) {
          const rows = byPath.get(relative) ?? []
          rows.push(source)
          byPath.set(relative, rows)
        }
      }
    } catch { partial = true }
  }
  const offset = page?.offset ?? Math.max(0, Math.floor(Number(url.searchParams.get("offset")) || 0))
  const root = await realpath(project.localPath).catch(() => null)
  const ignored = root && createIgnoreFilter(root)
  const query = page?.query?.toLowerCase()
  const groups = [...byPath].filter(([file]) => !query || path.basename(file).toLowerCase().includes(query)).map(([relative, rows]) => ({
    relative, rows: rows.sort((a, b) => b.deliveredAt - a.deliveredAt),
  })).sort((a, b) => b.rows[0]!.deliveredAt - a.rows[0]!.deliveredAt || a.relative.localeCompare(b.relative))
  const items: ProjectArtifact[] = []
  let index = offset
  while (index < groups.length && items.length < limit) {
    req.signal.throwIfAborted()
    const batch = groups.slice(index, index + limit - items.length)
    index += batch.length
    const candidates = await mapInBatches(batch, async ({ relative, rows }): Promise<ProjectArtifact | undefined> => {
      let through = -Infinity
      try { through = Number(await readFile(exclusion(store, id, relative), "utf8")) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") { partial = true; return } }
      const sources = rows.filter(row => row.deliveredAt > through && store.getChat(row.chatId)?.projectId === id)
      if (!sources.length) return
      const info = root && ignored ? await inspect(root, relative, ignored) : { missing: true, size: 0, mtimeMs: 0 }
      if (!info) return
      return { path: relative, name: path.basename(relative), kind: artifactKind(relative) ?? "file",
        ...info, previewable: Boolean(fileRenderer(relative)), sources }
    })
    for (const item of candidates) if (item) items.push(item)
  }
  return respond({ items, partial, nextOffset: index < groups.length ? index : undefined })
}
