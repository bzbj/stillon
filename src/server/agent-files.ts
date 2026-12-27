import { createHmac, randomBytes } from "node:crypto"
import type { EventStore } from "./event-store"
import type { PreviewFiles } from "./preview-files"
import { handleProjectArtifacts } from "./project-artifacts"
import { pageFields } from "./conversation-api"
import { handleProjectTree } from "./project-tree"
import type { ProjectTreeResponse } from "../shared/project-tree"
import type { ProjectArtifactsResponse } from "../shared/project-artifacts"

const key = randomBytes(32)
export function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } })
}

// References are short lived, stateless and scoped to the caller and workspace.
// They identify a path, not a snapshot. Always repeat the normal file checks.
export async function agentFiles(
  req: Request,
  url: URL,
  store: EventStore,
  files: PreviewFiles,
  projectId: string,
  caller: string,
  download: boolean,
  page?: {offset:number;query?:string},
) {
  if (!store.getProject(projectId)) return reply({ error: "WORKSPACE_NOT_FOUND" }, 404)
  const sign = (payload: string) =>
    createHmac("sha256", key)
      .update(JSON.stringify([caller, projectId, payload]))
      .digest("base64url")
  const ref = (path: string) => {
    const payload = Buffer.from(JSON.stringify([Date.now() + 900000, path])).toString("base64url")
    return payload + "." + sign(payload)
  }
  if (download) {
    const [payload, signature, extra] = (url.searchParams.get("fileRef") ?? "").split(".")
    if (!payload || extra !== undefined || sign(payload) !== signature)
      return reply({ error: "INVALID_REFERENCE" }, 403)
    const [expires, filePath] = JSON.parse(Buffer.from(payload, "base64url").toString())
    if (expires <= Date.now()) return reply({ error: "EXPIRED_REFERENCE" }, 410)
    const response = await files.content(
      req,
      { kind: "project-file", projectId, filePath, address: filePath, markdown: false },
      true,
      url.searchParams.has("chunkOffset") ? Number(url.searchParams.get("chunkOffset")) : undefined,
    )
    if (!response.ok && response.status !== 416) {
      await response.body?.cancel()
      return reply({ error: "FILE_UNAVAILABLE" }, response.status)
    }
    // Streaming relays replace HTTP framing. Preserve the original byte count separately.
    const length = response.headers.get("content-length")
    if (length !== null && !response.headers.has("x-stillon-file-size")) response.headers.set("x-stillon-file-size", length)
    return response
  }
  // Keep unpaged Agent HTTP requests compatible. A paging parameter opts
  // into the same bounded, executor-side search as workspace tools.
  if (!page && (url.searchParams.has("query") || url.searchParams.has("offset"))) {
    const offset = url.searchParams.get("offset") ?? "0"
    const start = pageFields.offset.safeParse(Number(offset))
    const query = pageFields.query.safeParse(url.searchParams.get("query") ?? undefined)
    if (!/^\d+$/.test(offset) || !start.success || !query.success ||
        url.searchParams.getAll("query").length > 1 || url.searchParams.getAll("offset").length > 1)
      return reply({ error: "INVALID_QUERY" }, 400)
    page = { offset: start.data ?? 0, query: query.data }
  }
  const outputs = url.searchParams.get("view") === "outputs"
  const target = new URL(
    "/api/projects/" + encodeURIComponent(projectId) + (outputs ? "/artifacts" : "/tree"),
    url,
  )
  target.searchParams.set("path", url.searchParams.get("path") ?? "")
  const response = await (outputs
    ? handleProjectArtifacts(req, target, store, page)
    : handleProjectTree(req, target, store, page))
  if (!response?.ok) {
    if (outputs) return response ?? reply({ error: "UNAVAILABLE" }, 404)
    await response?.body?.cancel()
    return response?.status === 400 ? reply({ error: "INVALID_DIRECTORY" }, 400)
      : reply({ error: "DIRECTORY_UNAVAILABLE" }, 404)
  }
  if (outputs) {
    const data: ProjectArtifactsResponse = await response.json()
    const items = data.items.filter(item => !item.missing)
      .map(({ sources: _sources, ...item }) => ({ ...item, fileRef: ref(item.path) }))
    return reply({ ...data, ...(page ? { nextOffset: data.nextOffset ?? null } : {}), items })
  }
  const data: ProjectTreeResponse = await response.json()
  return reply({
    ...data,
    entries: data.entries.map(item => {
      const path = data.path ? data.path + "/" + item.name : item.name
      return item.kind === "directory" ? { ...item, path } : { ...item, path, fileRef: ref(path) }
    }),
  })
}
