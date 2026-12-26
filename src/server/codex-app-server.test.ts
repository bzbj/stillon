import { describe, expect, spyOn, test } from "bun:test"
import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"
import { createForkSessionStatistics, sessionTokensPerSecond, updateSessionStatistics, type StatisticsRecord } from "../shared/session-statistics"
import { APP_VERSION } from "../shared/branding"
import { getCodexModelForRole } from "../shared/types"
import { CodexAppServerManager } from "./codex-app-server"

class FakeCodexProcess extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly messages: unknown[] = []
  killed = false

  constructor(
    private readonly onMessage?: (message: any, process: FakeCodexProcess) => void
  ) {
    super()
    let buffer = ""
    this.stdin.on("data", (chunk) => {
      buffer += chunk.toString()
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        if (!line.trim()) continue
        const message = JSON.parse(line)
        this.messages.push(message)
        this.onMessage?.(message, this)
      }
    })
  }

  kill() {
    this.killed = true
    this.emit("close", 0)
  }

  writeServerMessage(message: unknown) {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  writeStderr(message: string) {
    this.stderr.write(`${message}\n`)
  }

  closeWithCode(code: number) {
    this.emit("close", code)
  }
}

test("Codex TPS keeps updating after later measured settlements and excludes untimed steps", async () => {
  let now = 1000
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  const child = new FakeCodexProcess((message, process) => {
    if (message.method === "initialize") process.writeServerMessage({ id: message.id, result: {} })
    if (message.method === "thread/start") process.writeServerMessage({ id: message.id, result: { thread: { id: "timing-thread" } } })
    if (message.method === "turn/start") process.writeServerMessage({ id: message.id, result: { turn: { id: "timing-turn", status: "inProgress", error: null } } })
  })
  const manager = new CodexAppServerManager({ spawnProcess: () => child as never })
  const notify = async (method: string, params: object) => {
    child.writeServerMessage({ method, params: { threadId: "timing-thread", turnId: "timing-turn", ...params } })
    // PassThrough delivery is asynchronous in Bun; drain it before advancing
    // the synthetic observation clock to the next protocol event.
    await Bun.sleep(0)
  }
  const usage = (inputTokens: number, outputTokens: number, totalOutput: number) => notify("thread/tokenUsage/updated", { tokenUsage: {
    total: { inputTokens, outputTokens: totalOutput, cachedInputTokens: 0 },
    last: { inputTokens: 100, outputTokens, cachedInputTokens: 0 },
  } })
  try {
    await manager.startSession({ chatId: "timing", cwd: "/tmp/example", model: "gpt-5.4", sessionToken: null })
    const turn = await manager.startTurn({ collectStatistics: () => true, chatId: "timing", model: "gpt-5.4", content: "Synthetic timing", planMode: false, onToolRequest: async () => ({}) })
    now = 1200; await notify("item/agentMessage/delta", { itemId: "first", delta: "First" })
    now = 2200; await usage(100, 27, 27); await usage(100, 27, 27) // Duplicate settlement is ignored.
    now = 3000; await usage(200, 5, 32) // Tool-only response: usage but no streaming first token.
    now = 4000; await notify("item/reasoning/textDelta", { itemId: "next", delta: "Next" })
    now = 5000; await usage(300, 200, 232)
    await notify("turn/completed", { turn: { id: "timing-turn", status: "completed", error: null } })
    let state: StatisticsRecord | undefined
    const settled: number[] = []
    for await (const event of turn.stream) {
      if (!event.statistics) continue
      const previousSteps = state?.snapshot.sessionStats.steps ?? 0
      state = updateSessionStatistics(state, event.statistics)
      if (state.snapshot.sessionStats.steps > previousSteps) settled.push(sessionTokensPerSecond(state.snapshot)!)
    }
    expect(settled).toEqual([27, 27, 113.5])
    expect(state?.snapshot.sessionStats).toMatchObject({ turns: 1, steps: 3, ttftSteps: 2, decodeTokens: 227, decodeMs: 2000 })
    expect(state?.snapshot.tokenUsage.outputTokens).toBe(232)
  } finally { manager.stopAll(); clock.mockRestore() }
})

async function collectStream(stream: AsyncIterable<any>) {
  const items: any[] = []
  for await (const item of stream) {
    items.push(item)
  }
  return items
}

describe("CodexAppServerManager", () => {
  test("initializes app-server and starts a fresh thread", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      }
    })

    const spawnedEnvironments: NodeJS.ProcessEnv[] = []
    const manager = new CodexAppServerManager({
      getEnvironment: () => ({ ALL_PROXY: "socks5://127.0.0.1:1080" }),
      spawnProcess: (_cwd, environment) => {
        spawnedEnvironments.push(environment)
        return process as never
      },
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    expect(process.messages).toHaveLength(3)
    expect((process.messages[0] as any).method).toBe("initialize")
    expect((process.messages[0] as any).params.clientInfo).toMatchObject({
      title: "Still On",
      version: APP_VERSION,
    })
    expect((process.messages[1] as any).method).toBe("initialized")
    expect((process.messages[2] as any).method).toBe("thread/start")
    expect(spawnedEnvironments[0]?.ALL_PROXY).toBe("socks5://127.0.0.1:1080")
  })

  test("does not silently replace a missing resumed thread", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/resume") {
        child.writeServerMessage({
          id: message.id,
          error: { message: "thread/resume failed: thread not found" },
        })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-2" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await expect(manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: "missing-thread",
    })).rejects.toThrow("thread not found")

    expect(process.messages.map((message: any) => message.method)).toEqual([
      "initialize",
      "initialized",
      "thread/resume",
    ])
  })

  test("forks a thread when a pending fork session token is provided", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/fork") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-fork-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    const sessionToken = await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
      pendingForkSessionToken: "thread-source",
    })

    expect(sessionToken).toBe("thread-fork-1")
    expect(process.messages.map((message: any) => message.method)).toEqual([
      "initialize",
      "initialized",
      "thread/fork",
    ])
  })

  test.each(["gpt-5.4", "gpt-6.3-astra"])("maps %s model, fast mode and reasoning into app-server params", async (model) => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model, reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "completed", error: null } },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model,
      serviceTier: "fast",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model,
      effort: model === "gpt-6.3-astra" ? "persistent" : "xhigh",
      serviceTier: "fast",
      content: "Run pwd",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    await collectStream(turn.stream)

    const threadStart = process.messages.find((message: any) => message.method === "thread/start") as
      | { method: "thread/start"; params: { model?: string; serviceTier?: string } }
      | undefined
    const turnStart = process.messages.find((message: any) => message.method === "turn/start") as
      | { method: "turn/start"; params: { model?: string; effort?: string; serviceTier?: string; collaborationMode?: { settings?: { reasoning_effort?: string | null } } } }
      | undefined

    expect(threadStart?.params.model).toBe(model)
    expect(turnStart?.params.model).toBe(model)
    expect(threadStart?.params.serviceTier).toBe("fast")
    expect(turnStart?.params.effort).toBe(model === "gpt-6.3-astra" ? "persistent" : "xhigh")
    expect(turnStart?.params.serviceTier).toBe("fast")
    expect(turnStart?.params.collaborationMode?.settings?.reasoning_effort).toBe(turnStart?.params.effort)
  })

  test.each([false, true])("maps context usage independently of debug collection (enabled=%s)", async enabled => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-usage" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-usage", status: "completed", error: null } },
        })
        child.writeServerMessage({
          method: "thread/tokenUsage/updated",
          params: {
            threadId: "thread-usage",
            turnId: "turn-usage",
            tokenUsage: {
              total: {
                inputTokens: 11_833,
                cachedInputTokens: 3456,
                outputTokens: 6,
                reasoningOutputTokens: 0,
                totalTokens: 11_839,
              },
              last: {
                inputTokens: 120,
                cachedInputTokens: 0,
                outputTokens: 6,
                reasoningOutputTokens: 0,
                totalTokens: 126,
              },
              modelContextWindow: 258_400,
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-usage",
            turn: { id: "turn-usage", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      collectStatistics: () => enabled,
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "Hello",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const usageEvent = events.find((event) => event.type === "transcript" && event.entry.kind === "context_window_updated")

    const statistics = events.reduce<StatisticsRecord | undefined>((state, event) => event.statistics ? updateSessionStatistics(state, event.statistics) : state, undefined)
    if (enabled) {
      expect(statistics?.snapshot.tokenUsage).toEqual({ uncachedInputTokens: 8377, cacheReadTokens: 3456, cacheWriteTokens: 0, outputTokens: 6 })
      expect(statistics?.snapshot.sessionStats.steps).toBe(1)
    } else {
      expect(statistics).toBeUndefined()
      expect(events.some(event => event.type === "statistics")).toBe(false)
    }
    expect(usageEvent).toBeDefined()
    if (!usageEvent || usageEvent.type !== "transcript" || usageEvent.entry.kind !== "context_window_updated") {
      throw new Error("missing usage event")
    }

    expect(usageEvent.entry.usage).toMatchObject({
      usedTokens: 126,
      totalProcessedTokens: 11_839,
      maxTokens: 258_400,
      inputTokens: 120,
      cachedInputTokens: 0,
      outputTokens: 6,
      reasoningOutputTokens: 0,
      lastUsedTokens: 126,
      compactsAutomatically: true,
    })
  })

  test("generateStructured returns the final assistant JSON and stops the transient session", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-structured" }, model: "gpt-5.5", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-structured", status: "completed", error: null } },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-structured",
            turnId: "turn-structured",
            item: {
              type: "agentMessage",
              id: "msg-structured",
              text: "{\"title\":\"Codex title\"}",
              phase: "final_answer",
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-structured",
            turn: { id: "turn-structured", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    const result = await manager.generateStructured({
      cwd: "/tmp/project",
      prompt: "Return JSON",
    })

    expect(result).toBe("{\"title\":\"Codex title\"}")
    expect(process.killed).toBe(true)
    expect((process.messages.find((message: any) => message.method === "thread/start") as any)?.params.model).toBe(getCodexModelForRole("conversation"))
    expect((process.messages.find((message: any) => message.method === "turn/start") as any)?.params.model).toBe(getCodexModelForRole("conversation"))
  })

  test("maps command execution and agent output into the shared transcript stream", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/started",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "commandExecution",
              id: "call-1",
              command: "/bin/zsh -lc pwd",
              status: "inProgress",
            },
          },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "commandExecution",
              id: "call-1",
              command: "/bin/zsh -lc pwd",
              status: "completed",
              aggregatedOutput: "/tmp/project\n",
              exitCode: 0,
            },
          },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "agentMessage",
              id: "msg-1",
              text: "/tmp/project",
              phase: "final_answer",
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "Run pwd",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const transcriptKinds = events
      .filter((event) => event.type === "transcript")
      .map((event) => event.entry.kind)

    expect(events[0]).toEqual({ type: "session_token", sessionToken: "thread-1" })
    expect(transcriptKinds).toEqual(["system_init", "tool_call", "tool_result", "assistant_text", "result"])
  })

  test("emits only a compact boundary when Codex reports thread compaction", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "thread/compacted",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "/compact",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const transcriptKinds = events
      .filter((event) => event.type === "transcript")
      .map((event) => event.entry.kind)

    expect(transcriptKinds).toEqual(["system_init", "compact_boundary", "result"])
    expect(transcriptKinds).not.toContain("context_cleared")
  })

  test("maps fileChange updates into edit_file tool calls", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/started",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "fileChange",
              id: "call-1",
              changes: [
                {
                  path: "/tmp/project/test.md",
                  kind: {
                    type: "update",
                    move_path: null,
                  },
                  diff: "@@ -1,2 +1,2 @@\n-old line\n+new line",
                },
              ],
              status: "inProgress",
            },
          },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "fileChange",
              id: "call-1",
              changes: [
                {
                  path: "/tmp/project/test.md",
                  kind: {
                    type: "update",
                    move_path: null,
                  },
                  diff: "@@ -1,2 +1,2 @@\n-old line\n+new line",
                },
              ],
              status: "completed",
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "edit a file",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCall = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_call")

    expect(toolCall?.entry.kind).toBe("tool_call")
    if (!toolCall || toolCall.entry.kind !== "tool_call") throw new Error("missing tool call")
    expect(toolCall.entry.tool.toolKind).toBe("edit_file")
    expect(toolCall.entry.tool.toolName).toBe("Edit")
    expect(toolCall.entry.tool.input).toEqual({
      filePath: "/tmp/project/test.md",
      oldString: "old line",
      newString: "new line",
    })
  })

  test("maps fileChange adds into write_file tool calls", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/started",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "fileChange",
              id: "call-1",
              changes: [
                {
                  path: "/tmp/project/test.md",
                  kind: {
                    type: "add",
                    move_path: null,
                  },
                  diff: "@@ -0,0 +1,2 @@\n+hello\n+world",
                },
              ],
              status: "inProgress",
            },
          },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "fileChange",
              id: "call-1",
              changes: [
                {
                  path: "/tmp/project/test.md",
                  kind: {
                    type: "add",
                    move_path: null,
                  },
                  diff: "@@ -0,0 +1,2 @@\n+hello\n+world",
                },
              ],
              status: "completed",
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "write a file",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCall = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_call")

    expect(toolCall?.entry.kind).toBe("tool_call")
    if (!toolCall || toolCall.entry.kind !== "tool_call") throw new Error("missing tool call")
    expect(toolCall.entry.tool.toolKind).toBe("write_file")
    expect(toolCall.entry.tool.toolName).toBe("Write")
    expect(toolCall.entry.tool.input).toEqual({
      filePath: "/tmp/project/test.md",
      content: "hello\nworld",
    })
  })

  test("maps plain-text fileChange adds into write_file tool calls", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "fileChange",
              id: "call-1",
              changes: [
                {
                  path: "/tmp/project/test.md",
                  kind: {
                    type: "add",
                    move_path: null,
                  },
                  diff: "hello\nworld\n",
                },
              ],
              status: "completed",
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "write a file",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCall = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_call")

    expect(toolCall?.entry.kind).toBe("tool_call")
    if (!toolCall || toolCall.entry.kind !== "tool_call") throw new Error("missing tool call")
    expect(toolCall.entry.tool.toolKind).toBe("write_file")
    expect(toolCall.entry.tool.input).toEqual({
      filePath: "/tmp/project/test.md",
      content: "hello\nworld\n",
    })
  })

  test("maps plain-text fileChange deletes into delete_file tool calls", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "fileChange",
              id: "call-1",
              changes: [
                {
                  path: "/tmp/project/test.md",
                  kind: {
                    type: "delete",
                    move_path: null,
                  },
                  diff: "hello\nworld\n",
                },
              ],
              status: "completed",
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "delete a file",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCall = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_call")

    expect(toolCall?.entry.kind).toBe("tool_call")
    if (!toolCall || toolCall.entry.kind !== "tool_call") throw new Error("missing tool call")
    expect(toolCall.entry.tool.toolKind).toBe("delete_file")
    expect(toolCall.entry.tool.toolName).toBe("Delete")
    expect(toolCall.entry.tool.input).toEqual({
      filePath: "/tmp/project/test.md",
      content: "hello\nworld\n",
    })
  })

  test("splits multi-change fileChange items into multiple tool calls and results", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "fileChange",
              id: "call-1",
              changes: [
                {
                  path: "/tmp/project/one.md",
                  kind: {
                    type: "add",
                    move_path: null,
                  },
                  diff: "@@ -0,0 +1,2 @@\n+hello\n+world",
                },
                {
                  path: "/tmp/project/two.md",
                  kind: {
                    type: "update",
                    move_path: null,
                  },
                  diff: "@@ -1,2 +1,2 @@\n-old line\n+new line",
                },
              ],
              status: "completed",
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "change multiple files",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCalls = events.filter((event) => event.type === "transcript" && event.entry.kind === "tool_call")
    const toolResults = events.filter((event) => event.type === "transcript" && event.entry.kind === "tool_result")

    expect(toolCalls).toHaveLength(2)
    expect(toolResults).toHaveLength(2)

    expect(toolCalls[0]?.entry.kind).toBe("tool_call")
    expect(toolCalls[1]?.entry.kind).toBe("tool_call")
    if (toolCalls[0]?.entry.kind !== "tool_call" || toolCalls[1]?.entry.kind !== "tool_call") {
      throw new Error("missing tool calls")
    }

    expect(toolCalls[0].entry.tool.toolKind).toBe("write_file")
    expect(toolCalls[0].entry.tool.toolId).toBe("call-1:change:0")
    expect(toolCalls[0].entry.tool.input).toEqual({
      filePath: "/tmp/project/one.md",
      content: "hello\nworld",
    })

    expect(toolCalls[1].entry.tool.toolKind).toBe("edit_file")
    expect(toolCalls[1].entry.tool.toolId).toBe("call-1:change:1")
    expect(toolCalls[1].entry.tool.input).toEqual({
      filePath: "/tmp/project/two.md",
      oldString: "old line",
      newString: "new line",
    })

    expect(toolResults[0]?.entry.kind).toBe("tool_result")
    expect(toolResults[1]?.entry.kind).toBe("tool_result")
    if (toolResults[0]?.entry.kind !== "tool_result" || toolResults[1]?.entry.kind !== "tool_result") {
      throw new Error("missing tool results")
    }

    expect(toolResults[0].entry.toolId).toBe("call-1:change:0")
    expect(toolResults[1].entry.toolId).toBe("call-1:change:1")
  })

  test("maps plan updates into TodoWrite and synthesizes ExitPlanMode on successful plan turns", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "turn/plan/updated",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            explanation: "Plan the work",
            plan: [
              { step: "Inspect repo", status: "completed" },
              { step: "Implement changes", status: "inProgress" },
            ],
          },
        })
        child.writeServerMessage({
          method: "item/started",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "plan",
              id: "plan-1",
              text: "",
            },
          },
        })
        child.writeServerMessage({
          method: "item/plan/delta",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            itemId: "plan-1",
            delta: "## Plan\n\n- [x] Inspect repo\n- [ ] Implement changes",
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "make a plan",
      planMode: true,
      onToolRequest: async () => ({ confirmed: true }),
    })

    const events = await collectStream(turn.stream)
    const toolCalls = events
      .filter((event) => event.type === "transcript" && event.entry.kind === "tool_call")
      .map((event) => event.entry.tool)

    expect(toolCalls[0]?.toolKind).toBe("todo_write")
    expect(toolCalls[1]?.toolKind).toBe("exit_plan_mode")
    if (!toolCalls[1] || toolCalls[1].toolKind !== "exit_plan_mode") {
      throw new Error("missing ExitPlanMode tool")
    }
    expect(toolCalls[1].input.summary).toBe("Plan the work")
    expect(toolCalls[1].input.plan).toContain("## Plan")
  })

  test("maps collab agent tool calls into subagent_task", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "collabAgentToolCall",
              id: "agent-1",
              tool: "spawnAgent",
              status: "completed",
              senderThreadId: "thread-1",
              receiverThreadIds: ["thread-2"],
              prompt: "Inspect tests",
              agentsStates: {
                "thread-2": { status: "running", message: "Inspecting" },
              },
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "spawn an agent",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCall = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_call")

    expect(toolCall?.entry.kind).toBe("tool_call")
    if (!toolCall || toolCall.entry.kind !== "tool_call") throw new Error("missing tool call")
    expect(toolCall.entry.tool.toolKind).toBe("subagent_task")
    expect(toolCall.entry.tool.input).toEqual({ subagentType: "spawnAgent" })
  })

  test("uses the completed webSearch query when the started item is empty", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          method: "item/started",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "webSearch",
              id: "ws-1",
              query: "",
            },
          },
        })
        child.writeServerMessage({
          method: "item/completed",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            item: {
              type: "webSearch",
              id: "ws-1",
              query: "jake mor",
              action: {
                type: "search",
                query: "jake mor",
                queries: ["jake mor"],
              },
            },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "search",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCalls = events.filter((event) => event.type === "transcript" && event.entry.kind === "tool_call")

    expect(toolCalls).toHaveLength(1)
    const toolCall = toolCalls[0]
    if (toolCall.entry.kind !== "tool_call") throw new Error("missing tool call")
    expect(toolCall.entry.tool.toolKind).toBe("web_search")
    expect(toolCall.entry.tool.input).toEqual({ query: "jake mor" })
  })

  test("responds to unsupported dynamic tool requests with a generic tool error", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          id: "dyn-1",
          method: "item/tool/call",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            callId: "call-1",
            tool: "custom_tool",
            arguments: { value: 1 },
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "call tool",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const toolCall = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_call")
    const toolResult = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_result")
    const response = process.messages.find((message: any) => message.id === "dyn-1")

    expect(toolCall?.entry.kind).toBe("tool_call")
    if (!toolCall || toolCall.entry.kind !== "tool_call") throw new Error("missing tool call")
    expect(toolCall.entry.tool.toolKind).toBe("unknown_tool")
    expect(toolCall.entry.tool.toolName).toBe("custom_tool")
    expect(toolResult?.entry.kind).toBe("tool_result")
    expect(response).toEqual({
      id: "dyn-1",
      result: {
        contentItems: [{ type: "inputText", text: "Unsupported dynamic tool call: custom_tool" }],
        success: false,
      },
    })
  })

  test.each([false, true])("requestUserInput uses the official result and respects isSecret=%s", async (isSecret) => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          id: "req-1",
          method: "item/tool/requestUserInput",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            itemId: "ask-1",
            questions: [
              {
                id: "runtime",
                header: "Runtime",
                question: "Which runtime?",
                isOther: false,
                isSecret,
                options: null,
              },
            ],
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "ask me",
      planMode: false,
      onToolRequest: async ({ clarification }) => {
        expect(clarification).toBe(!isSecret)
        return {
          questions: [{ id: "runtime", question: "Which runtime?" }],
          answers: { runtime: "bun" },
        }
      },
    })

    const events = await collectStream(turn.stream)
    const askEntry = events.find((event) => event.type === "transcript" && event.entry.kind === "tool_call")
    expect(askEntry?.entry.tool.toolKind).toBe("ask_user_question")

    const response = process.messages.find((message: any) => message.id === "req-1")
    expect(response).toEqual({
      id: "req-1",
      result: {
        answers: {
          runtime: {
            answers: ["bun"],
          },
        },
      },
    })
  })

  test("falls back to question text when requestUserInput answers are keyed by prompt text", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          id: "req-1",
          method: "item/tool/requestUserInput",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            itemId: "ask-1",
            questions: [
              {
                id: "favorite_color",
                header: "Color",
                question: "What is your favorite color right now?",
                isOther: true,
                isSecret: false,
                options: [
                  { label: "Red", description: null },
                  { label: "Blue", description: null },
                ],
              },
            ],
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "ask me",
      planMode: false,
      onToolRequest: async () => ({
        questions: [{
          id: "favorite_color",
          question: "What is your favorite color right now?",
        }],
        answers: {
          "What is your favorite color right now?": "Red",
        },
      }),
    })

    await collectStream(turn.stream)

    const response = process.messages.find((message: any) => message.id === "req-1")
    expect(response).toEqual({
      id: "req-1",
      result: {
        answers: {
          favorite_color: {
            answers: ["Red"],
          },
        },
      },
    })
  })

  test("infers multi-select Codex questions from prompt text and returns multiple answers", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          id: "req-1",
          method: "item/tool/requestUserInput",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            itemId: "ask-1",
            questions: [
              {
                id: "runtimes",
                header: "Runtime",
                question: "Select all runtimes that apply",
                isOther: true,
                isSecret: false,
                options: [
                  { label: "bun", description: null },
                  { label: "node", description: null },
                ],
              },
            ],
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "ask me",
      planMode: false,
      onToolRequest: async ({ tool }) => {
        expect(tool.toolKind).toBe("ask_user_question")
        if (tool.toolKind !== "ask_user_question") {
          return {}
        }

        expect(tool.input.questions[0]?.multiSelect).toBe(true)

        return {
          questions: [{
            id: "runtimes",
            question: "Select all runtimes that apply",
            multiSelect: true,
          }],
          answers: {
            runtimes: ["bun", "node"],
          },
        }
      },
    })

    await collectStream(turn.stream)

    const response = process.messages.find((message: any) => message.id === "req-1")
    expect(response).toEqual({
      id: "req-1",
      result: {
        answers: {
          runtimes: {
            answers: ["bun", "node"],
          },
        },
      },
    })
  })

  test("sends approval decisions back to the app-server", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeServerMessage({
          id: "approval-1",
          method: "item/commandExecution/requestApproval",
          params: {
            threadId: "thread-1",
            turnId: "turn-1",
            itemId: "call-1",
            command: "rm -rf .",
            cwd: "/tmp/project",
          },
        })
        child.writeServerMessage({
          method: "turn/completed",
          params: {
            threadId: "thread-1",
            turn: { id: "turn-1", status: "completed", error: null },
          },
        })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "approve something",
      planMode: false,
      onToolRequest: async () => ({}),
      onApprovalRequest: async () => "accept",
    })

    await collectStream(turn.stream)

    const response = process.messages.find((message: any) => message.id === "approval-1")
    expect(response).toEqual({
      id: "approval-1",
      result: {
        decision: "accept",
      },
    })
  })

  test("uses the selected sandbox and presents approval requests when no override is supplied", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({ id: message.id, result: { thread: { id: "thread-1" } } })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({ id: message.id, result: { turn: { id: "turn-1", status: "inProgress", error: null } } })
        child.writeServerMessage({
          id: "approval-1",
          method: "item/commandExecution/requestApproval",
          params: { threadId: "thread-1", turnId: "turn-1", itemId: "call-1", command: "bun test", cwd: "/tmp/project" },
        })
      } else if (message.id === "approval-1" && message.result) {
        child.writeServerMessage({
          method: "turn/completed",
          params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed", error: null } },
        })
      }
    })
    const manager = new CodexAppServerManager({ spawnProcess: () => process as never })
    await manager.startSession({
      chatId: "chat-1", cwd: "/tmp/project", model: "gpt-6.2-sol", sessionToken: null, permissionMode: "request",
    })
    const requests: string[] = []
    const turn = await manager.startTurn({
      chatId: "chat-1", model: "gpt-6.2-sol", content: "run tests", planMode: false, permissionMode: "request",
      onToolRequest: async ({ tool, clarification }) => {
        expect(clarification).not.toBe(true)
        if (tool.toolKind !== "ask_user_question") throw new Error("expected approval question")
        requests.push(tool.input.questions[0]?.question ?? "")
        return { answers: { decision: ["Allow once"] } }
      },
    })
    const events = await collectStream(turn.stream)
    expect(requests[0]).toContain("bun test")
    expect(events.some((event) => event.type === "transcript" && event.entry?.kind === "tool_call")).toBe(true)
    expect((process.messages.find((message: any) => message.method === "thread/start") as any).params).toMatchObject({
      approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "workspace-write",
    })
    expect((process.messages.find((message: any) => message.method === "turn/start") as any).params.sandboxPolicy.type).toBe("workspaceWrite")
    expect(process.messages.find((message: any) => message.id === "approval-1")).toEqual({
      id: "approval-1", result: { decision: "accept" },
    })
  })

  test("interrupt sends turn/interrupt for the active turn", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
      } else if (message.method === "turn/interrupt") {
        child.writeServerMessage({ id: message.id, result: {} })
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "wait",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    await turn.interrupt()

    const interruptRequest = process.messages.find((message: any) => message.method === "turn/interrupt") as
      | { id: string; method: "turn/interrupt"; params: { threadId: string; turnId: string } }
      | undefined
    expect(interruptRequest).toBeDefined()
    if (!interruptRequest) throw new Error("missing interrupt request")
    expect(interruptRequest).toEqual({
      id: interruptRequest.id,
      method: "turn/interrupt",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
      },
    })
  })

  test("interrupt clears a pending exit-plan wait so a new turn can start immediately", async () => {
    let resolveToolRequest!: (value: unknown) => void

    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        if (message.params.input[0]?.text === "make a plan") {
          child.writeServerMessage({
            id: message.id,
            result: { turn: { id: "turn-plan", status: "completed", error: null } },
          })
          child.writeServerMessage({
            method: "turn/plan/updated",
            params: {
              threadId: "thread-1",
              turnId: "turn-plan",
              explanation: "Plan the work",
              plan: [{ step: "Inspect repo", status: "completed" }],
            },
          })
          child.writeServerMessage({
            method: "turn/completed",
            params: {
              threadId: "thread-1",
              turn: { id: "turn-plan", status: "completed", error: null },
            },
          })
        } else {
          child.writeServerMessage({
            id: message.id,
            result: { turn: { id: "turn-next", status: "completed", error: null } },
          })
          child.writeServerMessage({
            method: "turn/completed",
            params: {
              threadId: "thread-1",
              turn: { id: "turn-next", status: "completed", error: null },
            },
          })
        }
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "make a plan",
      planMode: true,
      onToolRequest: async () => await new Promise((resolve) => {
        resolveToolRequest = resolve
      }),
    })

    const iterator = turn.stream[Symbol.asyncIterator]()
    await iterator.next()
    await iterator.next()
    await iterator.next()
    await turn.interrupt()

    const nextTurn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "continue",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    await collectStream(nextTurn.stream)
    resolveToolRequest({})
  })

  test("emits an error result when the app-server exits mid-turn", async () => {
    const process = new FakeCodexProcess((message, child) => {
      if (message.method === "initialize") {
        child.writeServerMessage({ id: message.id, result: { userAgent: "codex-test" } })
      } else if (message.method === "thread/start") {
        child.writeServerMessage({
          id: message.id,
          result: { thread: { id: "thread-1" }, model: "gpt-5.4", reasoningEffort: "high" },
        })
      } else if (message.method === "turn/start") {
        child.writeServerMessage({
          id: message.id,
          result: { turn: { id: "turn-1", status: "inProgress", error: null } },
        })
        child.writeStderr("fatal: app-server crashed")
        child.closeWithCode(1)
      }
    })

    const manager = new CodexAppServerManager({
      spawnProcess: () => process as never,
    })

    await manager.startSession({
      chatId: "chat-1",
      cwd: "/tmp/project",
      model: "gpt-5.4",
      sessionToken: null,
    })

    const turn = await manager.startTurn({
      chatId: "chat-1",
      model: "gpt-5.4",
      content: "crash",
      planMode: false,
      onToolRequest: async () => ({}),
    })

    const events = await collectStream(turn.stream)
    const resultEvent = events.find((event) => event.type === "transcript" && event.entry.kind === "result")
    expect(resultEvent?.entry.subtype).toBe("error")
    expect(resultEvent?.entry.result).toContain("fatal: app-server crashed")
  })
})

test("app-server applies HTTPS only on a safe next-session boundary", async () => {
  let mode: "auto" | "https" = "auto"
  const spawned: { args: string[]; child: FakeCodexProcess }[] = []
  const manager = new CodexAppServerManager({
    getApiTransport: () => mode,
    getEnvironment: () => ({ CODEX_HOME: "/missing-stillon-transport-test" }),
    spawnProcess: (_cwd, _env, args) => {
      const child = new FakeCodexProcess((message, process) => {
        if (message.id !== undefined) process.writeServerMessage({ id: message.id, result: message.method === "initialize"
          ? { userAgent: "test" }
          : message.method === "turn/start" ? { turn: { id: "turn-transport" } }
          : { thread: { id: "thread-transport" }, model: "gpt-6.2-sol" } })
      })
      spawned.push({ args, child })
      return child as never
    },
  })
  const session = { chatId: "transport", cwd: "/tmp/project", model: "gpt-6.2-sol", sessionToken: "thread-transport" }
  try {
    await manager.startSession(session)
    expect(spawned[0]?.args).toEqual(["app-server"])
    mode = "https"
    await manager.startSession(session)
    expect(spawned[0]?.child.killed).toBe(true)
    expect(spawned[1]?.args[0]).toBe("app-server")
    expect(spawned[1]?.args.join(" ")).toContain("supports_websockets")
    await manager.startSession(session)
    expect(spawned).toHaveLength(2)
    const turn = await manager.startTurn({ chatId: "transport", model: "gpt-6.2-sol", content: "Hello", planMode: false, onToolRequest: async () => ({}) })
    mode = "auto"
    await expect(manager.startSession(session)).rejects.toThrow("current Codex turn")
    expect(spawned[1]?.child.killed).toBe(false)
    const events = collectStream(turn.stream)
    spawned[1]!.child.writeServerMessage({ method: "turn/completed", params: { threadId: "thread-transport", turn: { id: "turn-transport", status: "completed" } } })
    await events
    await manager.startSession(session)
    expect(spawned[1]?.child.killed).toBe(true)
    expect(spawned[2]?.args).toEqual(["app-server"])
  } finally { manager.stopAll() }
})

test("stopAll confirms the npm launcher and native server are gone without stopping background tools", async () => {
  const child = new FakeCodexProcess((message, process) => {
    if (message.id !== undefined) process.writeServerMessage({ id: message.id, result: message.method === "initialize" ? { userAgent: "test" } : { thread: { id: "thread" } } })
  })
  Object.assign(child, { pid: 123 })
  let processes = [
    { pid: 123, ppid: 1, startedAt: "1", command: "/usr/bin/node launcher.js", stat: "S" },
    { pid: 124, ppid: 123, startedAt: "2", command: "/example path/bin/codex app-server", stat: "S" },
    { pid: 125, ppid: 124, startedAt: "3", command: "/usr/bin/node preview.js", stat: "S" },
  ]
  const signaled: number[] = []
  const manager = new CodexAppServerManager({ spawnProcess: () => child as never, processControl: {
    listProcesses: async () => processes,
    isPidPresent: pid => processes.some(item => item.pid === pid),
    signal: pid => { signaled.push(pid); processes = processes.filter(item => item.pid !== pid); if (pid === 123) child.emit("close", 0) },
  } })
  await manager.startSession({ chatId: "example", cwd: "/example", model: "fixture", sessionToken: null })
  await manager.stopAll()
  expect(signaled).toEqual([123, 124])
  expect(processes.map(item => item.pid)).toEqual([125])
})

test.each([[true, ""], [false, ""], [true, "old-turn"], [false, "old-turn"]] as const)("fork/resume hydration during turn/start cannot count inherited usage (before response=%s, old turn=%s)", async (beforeResponse, oldTurn) => {
  const inherited = { totalTokens: 1100, inputTokens: 1000, cachedInputTokens: 200, outputTokens: 100 }
  const child = new FakeCodexProcess((message, process) => {
    if (message.method === "initialize") process.writeServerMessage({ id: message.id, result: {} })
    if (message.method === "thread/fork") process.writeServerMessage({ id: message.id, result: { thread: { id: "fork-thread" } } })
    if (message.method === "turn/start") {
      const bootstrap = { method: "thread/tokenUsage/updated", params: { threadId: "fork-thread", turnId: oldTurn, tokenUsage: { total: inherited, last: inherited } } }
      const delta = { method: "item/agentMessage/delta", params: { threadId: "fork-thread", turnId: "new-turn", itemId: "answer", delta: "new" } }
      const usage = { method: "thread/tokenUsage/updated", params: { threadId: "fork-thread", turnId: "new-turn", tokenUsage: { total: { inputTokens: 1100, cachedInputTokens: 220, outputTokens: 110 }, last: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 10 } } } }
      if (beforeResponse) {
        process.writeServerMessage(bootstrap); process.writeServerMessage(delta); process.writeServerMessage(usage)
      }
      process.writeServerMessage({ id: message.id, result: { turn: { id: "new-turn", status: "inProgress", error: null } } })
      if (!beforeResponse) {
        process.writeServerMessage(bootstrap); process.writeServerMessage(delta); process.writeServerMessage(usage)
      }
      process.writeServerMessage(usage)
      process.writeServerMessage({ method: "turn/completed", params: { threadId: "fork-thread", turn: { id: "new-turn", status: "completed", error: null } } })
    }
  })
  const manager = new CodexAppServerManager({ spawnProcess: () => child as never })
  try {
    await manager.startSession({ chatId: "fork", cwd: "/tmp/example", model: "gpt-5.4", sessionToken: null, pendingForkSessionToken: "parent" })
    const turn = await manager.startTurn({ collectStatistics: () => true, chatId: "fork", model: "gpt-5.4", content: "Continue", planMode: false, onToolRequest: async () => ({}) })
    let state = createForkSessionStatistics()
    for await (const event of turn.stream) if (event.statistics) state = updateSessionStatistics(state, event.statistics)
    expect(state.snapshot.tokenUsage).toEqual({ uncachedInputTokens: 80, cacheReadTokens: 20, cacheWriteTokens: 0, outputTokens: 10 })
    expect(state.snapshot.sessionStats.steps).toBe(1)
  } finally { manager.stopAll() }
})

test("routes blocking requests, revokes stale approvals and keeps goal updates", async () => {
  const child = new FakeCodexProcess((message, process) => {
    if (message.method === "initialize") process.writeServerMessage({ id: message.id, result: {} })
    if (message.method === "thread/start") process.writeServerMessage({ id: message.id, result: { thread: { id: "thread" } } })
    if (message.method === "turn/start") process.writeServerMessage({ id: message.id, result: { turn: { id: "turn", status: "inProgress" } } })
  })
  const manager = new CodexAppServerManager({ spawnProcess: () => child as never })
  await manager.startSession({ chatId: "demo", cwd: "/tmp", model: "demo", sessionToken: null })
  const approvals: string[] = []
  const turn = await manager.startTurn({ chatId: "demo", model: "demo", content: "hi", planMode: false,
    onToolRequest: async ({ tool, signal }) => {
      if (tool.toolId.startsWith("approval-")) {
        approvals.push(tool.toolId)
        if (approvals.length === 1) await new Promise<void>(resolve => signal!.addEventListener("abort", () => resolve()))
        return { answers: { decision: ["Allow once"] } }
      }
      return { answers: { field0: ["Yes"], field1: ["blue"], confirm: ["Submit"] } }
    },
  })
  const send = (method: string, id?: string, params: object = {}) =>
    child.writeServerMessage({ id, method, params: { threadId: "thread", turnId: "turn", ...params } })
  send("unknown/new", "unknown")
  send("unknown/notification")
  send("item/permissions/requestApproval", "permission")
  send("mcpServer/elicitation/request", "url", { mode: "url" })
  send("mcpServer/elicitation/request", "form", { mode: "form", message: "Choose", serverName: "demo",
    requestedSchema: { type: "object", properties: { ok: { type: "boolean" }, color: { type: "string", enum: ["red","blue"] } } } })
  send("item/commandExecution/requestApproval", "reused")
  send("serverRequest/resolved", undefined, { requestId: "reused", threadId: "other" })
  send("item/commandExecution/requestApproval", "reused")
  send("serverRequest/resolved", undefined, { requestId: "reused" })
  send("item/commandExecution/requestApproval", "reused")
  send("thread/goal/updated", undefined, { goal: { status: "active", objective: "verify" } })
  for (let i = 0; i < 100 && child.messages.filter((m: any) => m.result || m.error).length < 5; i++) await Bun.sleep(5)
  send("turn/completed", undefined, { turn: { id: "turn", status: "completed", error: null } })
  const events = await collectStream(turn.stream)
  const replies = (id: string) => child.messages.filter((m: any) => m.id === id)
  expect(replies("unknown")).toMatchObject([{ error: { code: -32601 } }])
  expect(replies("permission")).toEqual([{ id: "permission", result: { permissions: {}, scope: "turn", strictAutoReview: true } }])
  expect(replies("url")).toMatchObject([{ result: { action: "decline" } }])
  expect(replies("form")).toMatchObject([{ result: { action: "accept", content: { ok: true, color: "blue" } } }])
  expect(replies("reused")).toEqual([{ id: "reused", result: { decision: "accept" } }])
  expect(new Set(approvals).size).toBe(2)
  expect(events.some(e => e.entry?.status === "Goal (active): verify")).toBe(true)
  await manager.stopSession("demo")
})

describe("Composer predictions", () => {
  async function setup() {
    let turnNumber = 0
    const samples: any[] = []
    const cancels: any[] = []
    const child = new FakeCodexProcess((m, proc) => {
      const reply = (result: unknown) => proc.writeServerMessage({ id: m.id, result })
      if (m.method === "initialize") reply({})
      if (m.method === "thread/start") reply({ thread: { id: "thread" } })
      if (m.method === "turn/start") reply({ turn: { id: String(++turnNumber), status: "inProgress" } })
      if (m.method === "thread/sample") samples.push(m)
      if (m.method === "thread/sample/cancel") cancels.push(m)
    })
    const manager = new CodexAppServerManager({ spawnProcess: () => child as never })
    await manager.startSession({ chatId: "chat", cwd: "/tmp/example", model: "mock", sessionToken: null })
    const start = (allowPromptPrediction = true) => manager.startTurn({
      chatId: "chat", model: "mock", content: "Make a list", planMode: false,
      allowPromptPrediction, onToolRequest: async () => ({}),
    })
    const finish = async (turn: Awaited<ReturnType<typeof start>>, status = "completed") => {
      child.writeServerMessage({ method: "turn/completed", params: { threadId: "thread", turn: { id: String(turnNumber), status } } })
      const events = await collectStream(turn.stream)
      return events.find(e => e.entry?.kind === "result").entry._id as string
    }
    return { child, manager, start, finish, samples, cancels }
  }

  test("waits for a reader, verifies the result, and shares one sample across entries", async () => {
    const { child, manager, start, finish, samples } = await setup()
    try {
      const id = await finish(await start())
      expect(await manager.predictPrompt("chat", "old")).toBeNull()
      expect(await manager.predictPrompt("other", id)).toBeNull()
      expect(samples).toHaveLength(0)
      const a = manager.predictPrompt("chat", id)
      const b = manager.predictPrompt("chat", id)
      await Bun.sleep(1)
      expect(samples).toHaveLength(1)
      expect(samples[0].params).toMatchObject({ threadId: "thread", expectedTurnId: "1", disableMcp: true })
      child.writeServerMessage({ id: samples[0].id, result: { sourceTurnId: "1", text: '{"suggestion":"按优先级排序"}' } })
      expect(await a).toBe("按优先级排序")
      expect(await b).toBe("按优先级排序")
      expect(await manager.predictPrompt("chat", id)).toBe("按优先级排序")
      manager.clearPromptPredictions()
      expect(await manager.predictPrompt("chat", id)).toBeNull()
      expect(samples).toHaveLength(1)
      expect(child.messages.filter((m: any) => m.method === "turn/start")).toHaveLength(1)
    } finally { await manager.stopAll() }
  })

  test("a new turn and opt-out cancel pending samples and ignore late events", async () => {
    const { child, manager, start, finish, samples, cancels } = await setup()
    try {
      let id = await finish(await start())
      const first = manager.predictPrompt("chat", id)
      const next = await start()
      expect(await first).toBeNull()
      expect(cancels[0].params).toEqual({ requestId: samples[0].id })
      child.writeServerMessage({ id: samples[0].id, result: { sourceTurnId: "1", text: '{"suggestion":"Stale"}' } })
      expect(await manager.predictPrompt("chat", id)).toBeNull()
      id = await finish(next)
      const second = manager.predictPrompt("chat", id)
      manager.clearPromptPredictions()
      expect(await second).toBeNull()
      await Bun.sleep(1)
      expect(cancels[1].params).toEqual({ requestId: samples[1].id })
      expect(await manager.predictPrompt("chat", id)).toBeNull()
      const last = await start()
      manager.clearPromptPredictions()
      expect(await manager.predictPrompt("chat", await finish(last))).toBeNull()
      expect(samples).toHaveLength(2)
    } finally { await manager.stopAll() }
  })

  test("skips failures, interruptions and unauthorized turns, and backs off on older CLIs", async () => {
    const { child, manager, start, finish, samples } = await setup()
    try {
      for (const status of ["interrupted", "failed", "completed"]) {
        const id = await finish(await start(status !== "completed"), status)
        expect(await manager.predictPrompt("chat", id)).toBeNull()
      }
      expect(samples).toHaveLength(0)
      const result = manager.predictPrompt("chat", await finish(await start()))
      await Bun.sleep(1)
      child.writeServerMessage({ id: samples[0].id, error: { code: -32601, message: "Method not found" } })
      expect(await result).toBeNull()
      expect(await manager.predictPrompt("chat", await finish(await start()))).toBeNull()
      expect(samples).toHaveLength(1)
    } finally { await manager.stopAll() }
  })

  test("invalid sample text, wrong turn and disconnected server never produce a draft", async () => {
    const { child, manager, start, finish, samples } = await setup()
    try {
      for (const text of [null, "plain text", '{"suggestion":null}', '{"suggestion":"a\\nb"}',
        '{"suggestion":"/update-ui"}', JSON.stringify({ suggestion: "a".repeat(121) }), '{"suggestion":"wrong turn"}']) {
        const id = await finish(await start())
        const result = manager.predictPrompt("chat", id)
        await Bun.sleep(1)
        const sourceTurnId = text?.includes("wrong turn") ? "wrong" : String(samples.length)
        child.writeServerMessage({ id: samples.at(-1).id, result: { sourceTurnId, text } })
        expect(await result).toBeNull()
        expect(await manager.predictPrompt("chat", id)).toBeNull()
      }
      expect(samples).toHaveLength(7)
      const result = manager.predictPrompt("chat", await finish(await start()))
      child.closeWithCode(1)
      expect(await result).toBeNull()
    } finally { await manager.stopAll() }
  })
})
