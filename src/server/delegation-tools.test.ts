import { test, expect, spyOn } from "bun:test"
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { createHash } from "node:crypto"
import { CodexTransportManager } from "./codex-transport"
import { startStillOnServer } from "./server"
import type { HarnessTurn } from "./harness-types"

test("owner tools delegate through two workspaces and verify a file without local setup", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "delegate-"))
  const env = new Map<string, NodeJS.ProcessEnv>()
  const sessions = spyOn(CodexTransportManager.prototype, "startSession").mockImplementation(async (args) => {
    env.set(args.cwd, args.applicationEnvironment!)
    return "fixture"
  })
  const finish: (() => void)[] = []
  const turns = spyOn(CodexTransportManager.prototype, "startTurn").mockImplementation(
    async (): Promise<HarnessTurn> => {
      const end = Promise.withResolvers<void>()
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
            result: "ok",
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
    async function call(from: string, name: string, args: unknown = {}) {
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
      expect((await client.listTools()).tools.map((t) => t.name)).toContain("submit_task")
      expect((await client.callTool({ name: "list_workspaces", arguments: {} })).isError).not.toBe(true)
    } finally {
      await client.close()
    }
    const submit = (from: string, workspaceId: string) =>
      call(from, "submit_task", {
        workspaceId,
        text: "test",
        provider: "codex",
        requestId: crypto.randomUUID(),
      })
    expect((await call("A", "list_workspaces")).some((w: any) => w.id === c.id)).toBe(true)
    const task = await submit("A", b.id)
    expect((await call("A", "get_task", { taskId: task.taskId })).state).toBe("running")
    await submit("B", c.id)
    await expect(submit("C", a.id)).rejects.toThrow("cycle")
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
    await submit("C", d.id)
    await expect(submit("D", e.id)).rejects.toThrow("depth")
    await submit("A", e.id)
    const other = await workspace("other")
    await expect(submit("A", other.id)).rejects.toThrow("concurrency")
    finish[1]!()
    expect((await call("A", "get_task", { taskId: task.taskId, waitSeconds: 2 })).text).toBe("ok")
    await expect(call("B", "list_workspaces")).rejects.toThrow("delegation access")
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
    await expect(call("other", "list_workspaces")).rejects.toThrow("delegation access")
  } finally {
    socket.close()
    await app.stop()
    sessions.mockRestore()
    turns.mockRestore()
    title.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
}, 15000)
