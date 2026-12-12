import { checkDestination } from "./delegation"
import { z } from "zod"
import { createHash, randomUUID } from "node:crypto"
import { link, realpath, unlink } from "node:fs/promises"
import { createReadStream, createWriteStream } from "node:fs"
import { pipeline } from "node:stream/promises"
import { Readable, Transform } from "node:stream"
import path from "node:path"
import type { AgentCoordinator } from "./agent"
import type { EventStore } from "./event-store"
import type { WorkspaceEvents } from "./workspace-events"
import type { PreviewFiles } from "./preview-files"
import { agentOperation } from "./local-agent"

const workspaceId = z.string().min(1).max(256)
const hostId = z.string().regex(/^[a-f0-9]{32}$/)
const remoteTask = z.string().regex(/^[a-f0-9]{32}:[a-zA-Z0-9_-]{1,256}:[a-f0-9-]{36}$/)
const schemas = {
  list_workspaces: z.object({ scope: z.enum(["local", "connected"]).optional() }).strict(),
  submit_task: z
    .object({
      hostId: hostId.optional(),
      workspaceId,
      requestId: z.string().uuid(),
      text: z.string().min(1).max(12000),
      provider: z.enum(["codex", "claude"]).optional(),
    })
    .strict(),
  get_task: z
    .object({
      taskId: z.union([z.string().uuid(), remoteTask]),
      waitSeconds: z.number().int().min(0).max(10).optional(),
    })
    .strict(),
  list_files: z
    .object({
      hostId: hostId.optional(),
      workspaceId,
      path: z.string().optional(),
      view: z.enum(["tree", "outputs"]).optional(),
    })
    .strict(),
  download_file: z
    .object({
      hostId: hostId.optional(),
      workspaceId,
      fileRef: z.string().min(1),
      name: z
        .string()
        .min(1)
        .max(240)
        .regex(/^[^.\\/:\x00-\x1f][^\\/:\x00-\x1f]*$/),
      sha256: z
        .string()
        .regex(/^[a-fA-F0-9]{64}$/)
        .optional(),
    })
    .strict(),
}
const descriptions = {
  list_workspaces:
    "Default local discovery. Set scope to connected for other computers and accepted shares. Select by hostId and workspaceId.",
  submit_task:
    "Delegate a task locally or use hostId for a connected workspace. Use a fresh requestId UUID, reuse only for identical retries. Ask for the deliverable path and SHA-256.",
  get_task: "Check a submitted task. Use waitSeconds=10 to wait, repeat while running.",
  list_files:
    "List one workspace directory (relative path), or recent outputs with view=outputs. Use the reported path to identify the correct file.",
  download_file:
    "Copy a listed file into this workspace under a new filename. Verify bytes and optionally the source sha256 before publishing. Never overwrites.",
}
export const delegationTools = Object.entries(schemas).map(([name, schema]) => ({
  name,
  description: descriptions[name as keyof typeof schemas],
  inputSchema: z.toJSONSchema(schema),
}))

async function save(
  response: Response,
  root: string,
  name: string,
  expected: string | undefined,
  valid: () => boolean,
) {
  if (!response.body || !response.headers.get("content-disposition")?.startsWith("attachment;"))
    throw new Error("Expected attachment")
  const directory = await realpath(root)
  const temp = path.join(directory, ".stillon-" + randomUUID())
  const target = path.join(directory, name)
  const hash = createHash("sha256")
  let bytes = 0
  try {
    await pipeline(
      Readable.fromWeb(response.body as any),
      new Transform({
        transform(chunk, _, done) {
          hash.update(chunk)
          bytes += chunk.length
          done(null, chunk)
        },
      }),
      createWriteStream(temp, { flags: "wx", mode: 0o600 }),
    )
    const sha256 = hash.digest("hex")
    const check = createHash("sha256")
    for await (const chunk of createReadStream(temp)) check.update(chunk)
    const size = response.headers.get("x-stillon-file-size") ?? response.headers.get("content-length")
    if (
      size === null ||
      bytes !== Number(size) ||
      sha256 !== check.digest("hex") ||
      (expected && sha256 !== expected.toLowerCase())
    )
      throw new Error("File verification failed")
    if (!valid()) throw new Error("Delegation ended")
    await link(temp, target)
    return { path: name, bytes, sha256 }
  } finally {
    await unlink(temp).catch(() => {})
  }
}

export class DelegationTools {
  constructor(
    private agent: AgentCoordinator,
    private store: EventStore,
    private events: WorkspaceEvents,
    private files: PreviewFiles,
    private port: () => number,
    private connected: (payload: Record<string, unknown>, valid: () => boolean) => Promise<Response>,
  ) {}
  allowed(chat: string) {
    return Boolean(this.agent.delegationContext(chat))
  }
  async call(chat: string, name: string, raw: unknown) {
    const context = this.agent.delegationContext(chat)
    if (!context) throw new Error("No delegation access for this turn")
    const valid = () => this.agent.delegationContext(chat) === context
    const project = this.store.getProject(context.chain.at(-1)!)
    if (!project) throw new Error("Workspace unavailable")
    const remote = async (operation: string, args: Record<string, unknown> = {}) => {
      if (!valid()) throw new Error("Delegation ended")
      const result = await this.connected({ operation, chat, ...args }, valid)
      if (!result.ok) {
        const failure = await result.json().catch(() => null)
        throw new Error(failure?.error ?? "Connected workspace unavailable")
      }
      return result
    }
    const operation = async (route: string, params: Record<string, string> = {}, data?: unknown) => {
      if (!valid()) throw new Error("Delegation ended")
      const url = new URL("/api/agent/v1/" + route, "http://127.0.0.1:" + this.port())
      url.search = new URLSearchParams(params).toString()
      const body = data ? JSON.stringify(data) : undefined
      const req = new Request(url, {
        method: body ? "POST" : "GET",
        body,
        headers: body ? { "Content-Length": String(Buffer.byteLength(body)) } : {},
      })
      const result = await agentOperation(
        req,
        url,
        this.store,
        this.agent,
        this.events,
        this.files,
        "chat:" + chat,
        { chat, context },
      )
      if (!valid()) {
        await result.body?.cancel()
        throw new Error("Delegation ended")
      }
      if (!result.ok) throw new Error((await result.json()).error ?? "Operation failed")
      return result
    }
    switch (name) {
      case "list_workspaces":
        if (schemas.list_workspaces.parse(raw).scope === "connected") return (await remote("catalog")).json()
        return (await operation("workspaces")).json()
      case "submit_task": {
        const data = schemas.submit_task.parse(raw)
        if (data.hostId) {
          if (context.chain.length > 3) throw new Error("Delegation depth exceeded")
          const receipt = await (await remote("submit", data)).json()
          return {
            taskId: [data.hostId, data.workspaceId, z.string().uuid().parse(receipt.taskId)].join(":"),
          }
        }
        checkDestination(context, data.workspaceId)
        return (await operation("tasks", {}, data)).json()
      }
      case "get_task": {
        const { taskId, waitSeconds = 0 } = schemas.get_task.parse(raw)
        const [hostId, workspaceId, id] = taskId.split(":")
        const end = Date.now() + waitSeconds * 1000
        while (true) {
          const response = id
            ? await remote("status", { hostId, workspaceId, taskId: id })
            : await operation("tasks/" + taskId)
          const result = { ...(await response.json()), taskId }
          if (result.state !== "running" || Date.now() >= end) return result
          await Bun.sleep(Math.min(id ? 3000 : 500, Math.max(0, end - Date.now())))
        }
      }
      case "list_files": {
        const { hostId, workspaceId, path = "", view = "tree" } = schemas.list_files.parse(raw)
        if (hostId) return (await remote("files", { hostId, workspaceId, path, view })).json()
        return (await operation("files", { workspaceId, path, view })).json()
      }
      case "download_file": {
        const { hostId, workspaceId, fileRef, name, sha256 } = schemas.download_file.parse(raw)
        return save(
          hostId
            ? await remote("download", { hostId, workspaceId, fileRef })
            : await operation("download", { workspaceId, fileRef }),
          project.localPath,
          name,
          sha256,
          valid,
        )
      }
      default:
        throw new Error("Unknown delegation tool")
    }
  }
}
