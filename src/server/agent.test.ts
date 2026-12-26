import { BUNDLED_CLAUDE_MODEL_POLICY } from "../shared/types"
import { applyServerClaudeModelPolicy } from "./provider-catalog"
import { describe, expect, test } from "bun:test"
import {
  AgentCoordinator,
  buildAttachmentHintText,
  buildPromptText,
  maxClaudeContextWindowFromModelUsage,
  normalizeClaudeStreamMessage,
  normalizeClaudeUsageSnapshot,
} from "./agent"
import type { HarnessTurn } from "./harness-types"
import { getCodexModelForRole, type ChatAttachment, type ChatTurnPreferences, type TranscriptEntry } from "../shared/types"

function timestamped<T extends Omit<TranscriptEntry, "_id" | "createdAt">>(entry: T): TranscriptEntry {
  return {
    _id: crypto.randomUUID(),
    createdAt: Date.now(),
    ...entry,
  } as TranscriptEntry
}

async function waitFor(condition: () => boolean, timeoutMs = 2000) {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition")
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly values: T[] = []
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = []
  private closed = false

  push(value: T) {
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter({ done: false, value })
      return
    }
    this.values.push(value)
  }

  close() {
    this.closed = true
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ done: true, value: undefined as never })
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: async () => {
        if (this.values.length > 0) {
          return { done: false, value: this.values.shift() as T }
        }
        if (this.closed) {
          return { done: true, value: undefined as never }
        }
        return await new Promise<IteratorResult<T>>((resolve) => {
          this.waiters.push(resolve)
        })
      },
    }
  }
}

describe("normalizeClaudeStreamMessage", () => {
  test("normalizes assistant tool calls", () => {
    const entries = normalizeClaudeStreamMessage({
      type: "assistant",
      uuid: "msg-1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "tool-1",
            name: "Bash",
            input: {
              command: "pwd",
              timeout: 1000,
            },
          },
        ],
      },
    })

    expect(entries).toHaveLength(1)
    expect(entries[0]?.kind).toBe("tool_call")
    if (entries[0]?.kind !== "tool_call") throw new Error("unexpected entry")
    expect(entries[0].tool.toolKind).toBe("bash")
  })

  test("normalizes result messages", () => {
    const entries = normalizeClaudeStreamMessage({
      type: "result",
      subtype: "success",
      is_error: false,
      duration_ms: 3210,
      result: "done",
    })

    expect(entries).toHaveLength(1)
    expect(entries[0]?.kind).toBe("result")
    if (entries[0]?.kind !== "result") throw new Error("unexpected entry")
    expect(entries[0].durationMs).toBe(3210)
  })

  test("normalizes an interrupted Claude turn to a hidden interrupt marker, not an error", () => {
    for (const terminalReason of ["aborted_streaming", "aborted_tools"]) {
      const entries = normalizeClaudeStreamMessage({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        duration_ms: 354864,
        stop_reason: "tool_use",
        terminal_reason: terminalReason,
        errors: ["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use"],
      })

      expect(entries).toHaveLength(1)
      expect(entries[0]?.kind).toBe("interrupted")
      expect(entries[0]?.hidden).toBe(true)
    }
  })

  test("uses SDK error details for Claude error results without result text", () => {
    const [withErrors] = normalizeClaudeStreamMessage({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      duration_ms: 10,
      terminal_reason: "model_error",
      errors: ["[ede_diagnostic] internal", "Model request failed"],
    })
    if (withErrors?.kind !== "result") throw new Error("unexpected entry")
    expect(withErrors.isError).toBe(true)
    expect(withErrors.result).toBe("Model request failed")

    const [maxTurns] = normalizeClaudeStreamMessage({
      type: "result",
      subtype: "error_max_turns",
      is_error: true,
      duration_ms: 10,
      terminal_reason: "max_turns",
      errors: [],
    })
    if (maxTurns?.kind !== "result") throw new Error("unexpected entry")
    expect(maxTurns.result).toBe("Claude stopped after reaching the maximum number of turns.")
  })

  test("normalizes Claude usage snapshots from SDK usage payloads", () => {
    const snapshot = normalizeClaudeUsageSnapshot({
      input_tokens: 4,
      cache_creation_input_tokens: 2715,
      cache_read_input_tokens: 21144,
      output_tokens: 679,
      tool_uses: 2,
      duration_ms: 654,
    }, 200_000)

    expect(snapshot).toEqual({
      usedTokens: 24_542,
      inputTokens: 23_863,
      cachedInputTokens: 21_144,
      outputTokens: 679,
      lastUsedTokens: 24_542,
      lastInputTokens: 23_863,
      lastCachedInputTokens: 21_144,
      lastOutputTokens: 679,
      toolUses: 2,
      durationMs: 654,
      maxTokens: 200_000,
      compactsAutomatically: false,
    })
  })

  test("reads the max Claude context window from modelUsage", () => {
    expect(maxClaudeContextWindowFromModelUsage({
      "claude-opus-4-6": {
        contextWindow: 200_000,
      },
      "claude-opus-4-6[1m]": {
        contextWindow: 1_000_000,
      },
    })).toBe(1_000_000)
  })
})

describe("attachment prompt helpers", () => {
  test("leaves turns without uploads unchanged", () => {
    expect(buildPromptText("  Continue the report  ", [])).toBe("  Continue the report  ")
  })

  test("appends a structured attachment hint block for all attachment kinds", () => {
    const attachments: ChatAttachment[] = [
      {
        id: "image-1",
        kind: "image",
        displayName: "shot.png",
        absolutePath: "/tmp/project/.kanna/uploads/shot.png",
        relativePath: "./.kanna/uploads/shot.png",
        contentUrl: "/api/projects/project-1/uploads/shot.png/content",
        mimeType: "image/png",
        size: 512,
      },
      {
        id: "file-1",
        kind: "file",
        displayName: "spec.pdf",
        absolutePath: "/tmp/project/.kanna/uploads/spec.pdf",
        relativePath: "./.kanna/uploads/spec.pdf",
        contentUrl: "/api/projects/project-1/uploads/spec.pdf/content",
        mimeType: "application/pdf",
        size: 1234,
      },
    ]

    const prompt = buildPromptText("Review these", attachments)
    expect(prompt.startsWith("Review these")).toBe(true)
    expect(prompt).not.toContain("<stillon-workspace>")
    expect(prompt.endsWith("</kanna-attachments>")).toBe(true)
    expect(prompt).toContain("<kanna-attachments>")
    expect(prompt).toContain('path="/tmp/project/.kanna/uploads/shot.png"')
    expect(prompt).toContain('project_path="./.kanna/uploads/spec.pdf"')
  })

  test("supports attachment-only prompts", () => {
    const attachments: ChatAttachment[] = [{
      id: "file-1",
      kind: "file",
      displayName: "todo.txt",
      absolutePath: "/tmp/project/.kanna/uploads/todo.txt",
      relativePath: "./.kanna/uploads/todo.txt",
      contentUrl: "/api/projects/project-1/uploads/todo.txt/content",
      mimeType: "text/plain",
      size: 32,
    }]

    expect(buildPromptText("", attachments)).toContain("Please inspect the attached files.")
  })

  test("escapes xml attribute values for attachment hint markup", () => {
    const hint = buildAttachmentHintText([{
      id: "file-1",
      kind: "file",
      displayName: "\"report\" <draft>.txt",
      absolutePath: "/tmp/project/.kanna/uploads/report.txt",
      relativePath: "./.kanna/uploads/report.txt",
      contentUrl: "/api/projects/project-1/uploads/report.txt/content",
      mimeType: "text/plain",
      size: 64,
    }])

    expect(hint).toContain("&quot;report&quot; &lt;draft&gt;.txt")
  })
})

describe("AgentCoordinator codex integration", () => {
  test("generates a chat title in the background on the first user message", async () => {
    let releaseTitle!: () => void
    const titleGate = new Promise<void>((resolve) => {
      releaseTitle = resolve
    })
    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "",
            }),
          }
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {},
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
      generateTitle: async () => {
        await titleGate
        return {
          title: "Generated title",
          usedFallback: false,
          failureMessage: null,
        }
      },
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "first message",
      model: "gpt-5.4",
    })

    expect(store.chat.title).toBe("first message")
    releaseTitle()
    await waitFor(() => store.chat.title === "Generated title")
    expect(store.messages[0]?.kind).toBe("user_prompt")
  })

  test("does not overwrite a manual rename when background title generation finishes later", async () => {
    let releaseTitle!: () => void
    const titleGate = new Promise<void>((resolve) => {
      releaseTitle = resolve
    })
    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "",
            }),
          }
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {},
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
      generateTitle: async () => {
        await titleGate
        return {
          title: "Generated title",
          usedFallback: false,
          failureMessage: null,
        }
      },
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "first message",
      model: "gpt-5.4",
    })

    await store.renameChat("chat-1", "Manual title")
    releaseTitle()
    await waitFor(() => store.turnFinishedCount === 1)

    expect(store.chat.title).toBe("Manual title")
  })

  test("reports provider failure without a second rename after the optimistic title", async () => {
    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "",
            }),
          }
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {},
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const backgroundErrors: string[] = []
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
      generateTitle: async () => ({
        title: "first message",
        usedFallback: true,
        failureMessage: "claude failed conversation title generation: Not authenticated",
      }),
    })
    coordinator.setBackgroundErrorReporter((message) => {
      backgroundErrors.push(message)
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "first message",
      model: "gpt-5.4",
    })

    expect(store.chat.title).toBe("first message")
    await waitFor(() => store.turnFinishedCount === 1)
    expect(store.chat.title).toBe("first message")
    expect(backgroundErrors).toEqual([
      "[title-generation] chat chat-1 failed provider title generation: claude failed conversation title generation: Not authenticated",
    ])
  })

  test("binds codex provider and reuses the session token on later turns", async () => {
    const sessionCalls: Array<{ chatId: string; sessionToken: string | null }> = []
    const fakeCodexManager = {
      async startSession(args: { chatId: string; sessionToken: string | null }) {
        sessionCalls.push({ chatId: args.chatId, sessionToken: args.sessionToken })
      },
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield { type: "session_token" as const, sessionToken: "thread-1" }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "",
            }),
          }
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {},
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "first",
    })

    await waitFor(() => store.turnFinishedCount === 1)
    expect(store.chat.provider).toBe("codex")
    expect(store.chat.sessionToken).toBe("thread-1")
    expect(sessionCalls).toEqual([{ chatId: "chat-1", sessionToken: null }])

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      content: "second",
    })

    await waitFor(() => store.turnFinishedCount === 2)
    expect(sessionCalls).toEqual([
      { chatId: "chat-1", sessionToken: null },
      { chatId: "chat-1", sessionToken: "thread-1" },
    ])
  })

  test("maps codex model options into session and turn settings", async () => {
    const sessionCalls: Array<{ chatId: string; sessionToken: string | null; serviceTier?: string }> = []
    const turnCalls: Array<{ effort?: string; serviceTier?: string }> = []

    const fakeCodexManager = {
      async startSession(args: { chatId: string; sessionToken: string | null; serviceTier?: string }) {
        sessionCalls.push({
          chatId: args.chatId,
          sessionToken: args.sessionToken,
          serviceTier: args.serviceTier,
        })
      },
      async startTurn(args: { effort?: string; serviceTier?: string }): Promise<HarnessTurn> {
        turnCalls.push({
          effort: args.effort,
          serviceTier: args.serviceTier,
        })

        async function* stream() {
          yield { type: "session_token" as const, sessionToken: "thread-1" }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "",
            }),
          }
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {},
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "opt in",
      modelOptions: {
        codex: {
          reasoningEffort: "xhigh",
          fastMode: true,
        },
      },
    })

    await waitFor(() => store.turnFinishedCount === 1)

    expect(sessionCalls).toEqual([{ chatId: "chat-1", sessionToken: null, serviceTier: "fast" }])
    expect(turnCalls).toEqual([{ effort: "xhigh", serviceTier: "fast" }])
    expect(store.chat.lastTurnPreferences).toEqual({
      provider: "codex",
      model: getCodexModelForRole("conversation"),
      modelOptions: { reasoningEffort: "xhigh", fastMode: true },
      permissionMode: "full",
    })
  })

  test("approving synthetic codex ExitPlanMode starts a hidden follow-up turn and can clear context", async () => {
    const sessionCalls: Array<{ chatId: string; sessionToken: string | null }> = []
    const startTurnCalls: Array<{ content: string; planMode: boolean }> = []
    let turnCount = 0

    const fakeCodexManager = {
      async startSession(args: { chatId: string; sessionToken: string | null }) {
        sessionCalls.push({ chatId: args.chatId, sessionToken: args.sessionToken })
      },
      async startTurn(args: {
        content: string
        planMode: boolean
        onToolRequest: (request: any) => Promise<unknown>
      }): Promise<HarnessTurn> {
        startTurnCalls.push({ content: args.content, planMode: args.planMode })
        turnCount += 1

        async function* firstStream() {
          yield { type: "session_token" as const, sessionToken: "thread-1" }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "tool_call",
              tool: {
                kind: "tool",
                toolKind: "exit_plan_mode",
                toolName: "ExitPlanMode",
                toolId: "exit-1",
                input: {
                  plan: "## Plan\n\n- [ ] Ship it",
                  summary: "Plan summary",
                },
              },
            }),
          }
          await args.onToolRequest({
            tool: {
              kind: "tool",
              toolKind: "exit_plan_mode",
              toolName: "ExitPlanMode",
              toolId: "exit-1",
              input: {
                plan: "## Plan\n\n- [ ] Ship it",
                summary: "Plan summary",
              },
            },
          })
        }

        async function* secondStream() {
          yield { type: "session_token" as const, sessionToken: "thread-2" }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "",
            }),
          }
        }

        return {
          provider: "codex",
          stream: turnCount === 1 ? firstStream() : secondStream(),
          interrupt: async () => {},
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "plan this",
    })

    await waitFor(() => coordinator.getPendingTool("chat-1")?.toolKind === "exit_plan_mode")

    await coordinator.respondTool({
      type: "chat.respondTool",
      chatId: "chat-1",
      toolUseId: "exit-1",
      result: {
        confirmed: true,
        clearContext: true,
        message: "Use the fast path",
      },
    })

    await waitFor(() => store.turnFinishedCount === 1)

    expect(startTurnCalls).toEqual([
      { content: "plan this", planMode: false },
      { content: "Proceed with the approved plan. Additional guidance: Use the fast path", planMode: false },
    ])
    expect(sessionCalls).toEqual([
      { chatId: "chat-1", sessionToken: null },
      { chatId: "chat-1", sessionToken: null },
    ])
    expect(store.messages.filter((entry) => entry.kind === "user_prompt")).toHaveLength(1)
    expect(store.messages.some((entry) => entry.kind === "context_cleared")).toBe(true)
    expect(store.chat.sessionToken).toBe("thread-2")
  })

  test("cancelling a waiting ask-user-question records a discarded tool result", async () => {
    let releaseInterrupt!: () => void
    let questionResult: Promise<unknown> = Promise.resolve(null)
    const interrupted = new Promise<void>((resolve) => {
      releaseInterrupt = resolve
    })

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(args: {
        onToolRequest: (request: any) => Promise<unknown>
      }): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          questionResult = args.onToolRequest({
            tool: {
              kind: "tool",
              toolKind: "ask_user_question",
              toolName: "AskUserQuestion",
              toolId: "question-1",
              input: {
                questions: [{ question: "Provider?" }],
              },
            },
          })
          await interrupted
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {
            releaseInterrupt()
          },
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "ask me something",
    })

    await waitFor(() => coordinator.getPendingTool("chat-1")?.toolKind === "ask_user_question")
    await coordinator.cancel("chat-1")

    expect(await questionResult).toEqual({ discarded: true, answers: {} })

    const discardedResult = store.messages.find((entry) => entry.kind === "tool_result" && entry.toolId === "question-1")
    expect(discardedResult).toBeDefined()
    if (!discardedResult || discardedResult.kind !== "tool_result") {
      throw new Error("missing discarded ask-user-question result")
    }
    expect(discardedResult.content).toEqual({ discarded: true, answers: {} })
    expect(store.messages.some((entry) => entry.kind === "interrupted")).toBe(true)
  })

  test("serializes simultaneous Codex questions so each receives its own answer", async () => {
    let answers: unknown[] = []
    const question = (toolId: string) => ({
      tool: {
        kind: "tool",
        toolKind: "ask_user_question",
        toolName: "AskUserQuestion",
        toolId,
        input: { questions: [{ question: toolId }] },
      },
    })
    const fakeCodexManager = {
      async startSession() {},
      async startTurn(args: { onToolRequest: (request: any) => Promise<unknown> }): Promise<HarnessTurn> {
        async function* stream() {
          answers = await Promise.all([
            args.onToolRequest(question("question-1")),
            args.onToolRequest(question("question-2")),
          ])
          yield {
            type: "transcript" as const,
            entry: timestamped({ kind: "result", subtype: "success", isError: false, durationMs: 0, result: "" }),
          }
        }
        return { provider: "codex", stream: stream(), interrupt: async () => {}, close: () => {} }
      },
    }
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({ type: "chat.send", chatId: "chat-1", provider: "codex", content: "ask twice" })
    await waitFor(() => coordinator.getPendingTool("chat-1")?.toolUseId === "question-1")
    await coordinator.respondTool({ type: "chat.respondTool", chatId: "chat-1", toolUseId: "question-1", result: { answers: { first: ["A"] } } })
    await waitFor(() => coordinator.getPendingTool("chat-1")?.toolUseId === "question-2")
    await coordinator.respondTool({ type: "chat.respondTool", chatId: "chat-1", toolUseId: "question-2", result: { answers: { second: ["B"] } } })
    await waitFor(() => store.turnFinishedCount === 1)

    expect(answers).toEqual([{ answers: { first: ["A"] } }, { answers: { second: ["B"] } }])
  })

  test("UI unblocks immediately when result arrives even if stream stays open", async () => {
    let resolveStream!: () => void

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          // Produce the result event
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 120_000,
              result: "done",
            }),
          }
          // Stream stays open (simulates background tasks still running)
          await new Promise<void>((resolve) => {
            resolveStream = resolve
          })
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {},
          close: () => {
            resolveStream?.()
          },
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "run something with a background task",
    })

    // Wait for the result message to be persisted
    await waitFor(() => store.messages.some((entry) => entry.kind === "result"))

    // The active turn should be removed even though the stream is still open.
    // This is the key assertion: the UI should show idle (not "Running...")
    // so the user can send new messages without hitting stop.
    expect(coordinator.getActiveStatuses().has("chat-1")).toBe(false)
    expect(store.turnFinishedCount).toBe(1)

    // The stream is still open, so it should be draining
    expect(coordinator.getDrainingChatIds().has("chat-1")).toBe(true)
    expect(coordinator.hasActiveWork()).toBe(true)
    expect(coordinator.activeWorkReasons()).toContain("draining-stream")

    // Clean up the hanging stream
    resolveStream()

    // After the stream closes, draining should stop
    await waitFor(() => !coordinator.getDrainingChatIds().has("chat-1"))
  })

  test("stopDraining closes the stream and removes from draining set", async () => {
    let resolveStream!: () => void
    let streamClosed = false

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "done",
            }),
          }
          await new Promise<void>((resolve) => {
            resolveStream = resolve
          })
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {},
          close: () => {
            streamClosed = true
            resolveStream?.()
          },
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "work",
    })

    await waitFor(() => coordinator.getDrainingChatIds().has("chat-1"))

    await coordinator.stopDraining("chat-1")

    expect(coordinator.getDrainingChatIds().has("chat-1")).toBe(false)
    expect(streamClosed).toBe(true)
  })

  test("cancel immediately leaves the active state and reports stopping until the run is gone", async () => {
    let resolveInterrupt!: () => void
    const interruptCalled = new Promise<void>((resolve) => {
      resolveInterrupt = resolve
    })
    // interrupt() that hangs until we resolve it — simulating a slow SDK
    let interruptDone = false

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          // Stream that never ends (simulates the SDK hanging)
          await new Promise(() => {})
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {
            resolveInterrupt()
            // Hang to simulate a slow interrupt
            await new Promise<void>((resolve) => {
              setTimeout(() => {
                interruptDone = true
                resolve()
              }, 100)
            })
          },
          close: () => {},
        }
      },
    }

    const stateChanges: number[] = []
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {
        stateChanges.push(Date.now())
      },
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "do something",
    })

    // Wait for the turn to be running
    await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "running")

    // Cancel — this should immediately remove from active turns
    const cancelPromise = coordinator.cancel("chat-1")

    // The turn leaves activeTurns immediately, BEFORE interrupt() resolves,
    // and the chat reports "stopping" rather than idle while it is torn down.
    await interruptCalled
    expect(coordinator.activeTurns.has("chat-1")).toBe(false)
    expect(coordinator.getActiveStatuses().get("chat-1")).toBe("stopping")
    expect(interruptDone).toBe(false) // interrupt is still in progress

    await cancelPromise
    expect(coordinator.getActiveStatuses().has("chat-1")).toBe(false)

    // Verify only one "interrupted" message was appended
    const interruptedMessages = store.messages.filter((entry) => entry.kind === "interrupted")
    expect(interruptedMessages).toHaveLength(1)
  })

  test("concurrent cancel calls only produce a single interrupted message", async () => {
    let resolveStream!: () => void

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          await new Promise<void>((resolve) => {
            resolveStream = resolve
          })
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {
            resolveStream()
          },
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "work",
    })

    await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "running")

    // Fire multiple cancel calls concurrently (simulating repeated stop button clicks)
    await Promise.all([
      coordinator.cancel("chat-1"),
      coordinator.cancel("chat-1"),
      coordinator.cancel("chat-1"),
    ])

    // Only one "interrupted" message should exist
    const interruptedMessages = store.messages.filter((entry) => entry.kind === "interrupted")
    expect(interruptedMessages).toHaveLength(1)
  })

  test("runTurn stops processing events after cancel", async () => {
    let resolveStream!: () => void

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          // Wait for cancel, then yield another event that should be ignored
          await new Promise<void>((resolve) => {
            resolveStream = resolve
          })
          // This event arrives after cancel — should not be processed
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "assistant_text",
              text: "this should be ignored after cancel",
            }),
          }
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {
            resolveStream()
          },
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "work",
    })

    await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "running")

    const messageCountBefore = store.messages.filter((entry) => entry.kind === "assistant_text").length
    await coordinator.cancel("chat-1")

    // Give the stream time to yield the extra event
    await new Promise((resolve) => setTimeout(resolve, 50))

    const postCancelTextMessages = store.messages.filter((entry) => entry.kind === "assistant_text")
    expect(postCancelTextMessages.length).toBe(messageCountBefore)
  })

  test("cancelling a waiting codex exit-plan prompt discards it without starting a follow-up turn", async () => {
    let releaseInterrupt!: () => void
    const interrupted = new Promise<void>((resolve) => {
      releaseInterrupt = resolve
    })
    const startTurnCalls: string[] = []

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(args: {
        content: string
        onToolRequest: (request: any) => Promise<unknown>
      }): Promise<HarnessTurn> {
        startTurnCalls.push(args.content)

        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "tool_call",
              tool: {
                kind: "tool",
                toolKind: "exit_plan_mode",
                toolName: "ExitPlanMode",
                toolId: "exit-1",
                input: {
                  plan: "## Plan",
                },
              },
            }),
          }
          await args.onToolRequest({
            tool: {
              kind: "tool",
              toolKind: "exit_plan_mode",
              toolName: "ExitPlanMode",
              toolId: "exit-1",
              input: {
                plan: "## Plan",
              },
            },
          })
          await interrupted
        }

        return {
          provider: "codex",
          stream: stream(),
          interrupt: async () => {
            releaseInterrupt()
          },
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "plan this",
    })

    await waitFor(() => coordinator.getPendingTool("chat-1")?.toolKind === "exit_plan_mode")
    await coordinator.cancel("chat-1")

    const discardedResult = store.messages.find((entry) => entry.kind === "tool_result" && entry.toolId === "exit-1")
    expect(discardedResult).toBeDefined()
    if (!discardedResult || discardedResult.kind !== "tool_result") {
      throw new Error("missing discarded exit-plan result")
    }
    expect(discardedResult.content).toEqual({ discarded: true })
    expect(startTurnCalls).toEqual(["plan this"])
  })
})

describe("AgentCoordinator cancellation (#109)", () => {
  test("does not resume a cancelled chat until the previous writer has exited", async () => {
    let releaseInterrupt!: () => void
    const interruptGate = new Promise<void>((resolve) => {
      releaseInterrupt = resolve
    })
    let startedTurns = 0

    const fakeCodexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        startedTurns += 1
        async function* stream() {
          yield {
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "codex",
              model: "gpt-5.4",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          }
          // Never completes: the turn stays active until it is cancelled.
          await new Promise<void>(() => {})
        }

        return {
          provider: "codex",
          stream: stream(),
          // Stands in for a Codex process that takes time to release its
          // thread-writer lock after being signalled.
          interrupt: async () => {
            await interruptGate
          },
          close: () => {},
        }
      },
    }

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: fakeCodexManager as never,
      generateTitle: async () => ({ title: "t", usedFallback: false, failureMessage: null }),
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "first message",
      model: "gpt-5.4",
    })
    expect(startedTurns).toBe(1)

    // Cancel blocks on interrupt(), i.e. the old writer is still alive.
    const cancelled = coordinator.cancel("chat-1")
    await waitFor(() => !coordinator.activeTurns.has("chat-1"))

    // The chat is sendable again, but resuming now would race the old writer.
    const resent = coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "second message",
      model: "gpt-5.4",
    })

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(startedTurns).toBe(1)

    // Once the writer is gone the resume proceeds.
    releaseInterrupt()
    await cancelled
    await resent
    expect(startedTurns).toBe(2)
  })
})

interface FakeCodexRun {
  content: string
  events: AsyncEventQueue<any>
  interruptCalls: number
  closeCalls: number
}

/**
 * A Codex manager whose runs stay up until the test finishes or stops them.
 * `interrupt` / `close` stand in for the provider confirming its process is gone.
 */
function createFakeCodexRuns(options: {
  interrupt?: (run: FakeCodexRun) => Promise<void>
  close?: (run: FakeCodexRun) => void | Promise<void>
} = {}) {
  const runs: FakeCodexRun[] = []
  const manager = {
    async startSession() {},
    async startTurn(args: { content: string }): Promise<HarnessTurn> {
      const events = new AsyncEventQueue<any>()
      const run: FakeCodexRun = { content: args.content, events, interruptCalls: 0, closeCalls: 0 }
      runs.push(run)
      events.push({
        type: "transcript" as const,
        entry: timestamped({
          kind: "system_init",
          provider: "codex",
          model: "gpt-5.4",
          tools: [],
          agents: [],
          slashCommands: [],
          mcpServers: [],
        }),
      })
      return {
        provider: "codex",
        stream: events,
        interrupt: async () => {
          run.interruptCalls += 1
          await options.interrupt?.(run)
          events.close()
        },
        close: () => {
          run.closeCalls += 1
          return options.close?.(run)
        },
      }
    },
    async generateStructured() {
      return null
    },
    stopSession() {},
    stopAll() {},
  }
  return { manager, runs }
}

function finishRun(run: FakeCodexRun) {
  run.events.push({
    type: "transcript" as const,
    entry: timestamped({ kind: "result", subtype: "success", isError: false, durationMs: 0, result: "done" }),
  })
  run.events.close()
}

function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

async function startRunning(coordinator: AgentCoordinator, content = "message-A") {
  await coordinator.send({ type: "chat.send", chatId: "chat-1", provider: "codex", content, model: "gpt-5.4" })
  await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "running")
}

async function enqueue(coordinator: AgentCoordinator, content: string) {
  const { queuedMessageId } = await coordinator.enqueue({
    type: "message.enqueue",
    chatId: "chat-1",
    content,
    provider: "codex",
    model: "gpt-5.4",
  })
  return queuedMessageId
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

describe("Codex App Server follow-ups", () => {
  const follow = { type: "message.enqueue", chatId: "chat-1", provider: "codex", model: "gpt-5.4", steer: true } as const
  async function setup(onSteer?: (text: string) => Promise<void>) {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const calls: string[] = []
    Object.assign(manager, {
      supportsNativeSteer: true,
      getActiveTurnId: () => "turn-1",
      async steerTurn(args: { content: string; expectedTurnId: string; clientUserMessageId: string }) {
        expect(args.expectedTurnId).toBe("turn-1")
        expect(args.clientUserMessageId).toBeTruthy()
        calls.push(args.content)
        await onSteer?.(args.content)
        return { turnId: "turn-1" }
      },
    })
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })
    await startRunning(coordinator)
    return { coordinator, runs, store, calls }
  }

  test("only confirmed owner uploads from the same selection are available during steer and queue drain", async () => {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const calls: string[] = []
    const grant = crypto.randomUUID()
    let current: string = grant
    Object.assign(manager, {
      supportsNativeSteer: true, getActiveTurnId: () => "turn",
      async steerTurn({content}: {content:string}) {
        calls.push(content)
        return {turnId:"turn"}
      },
    })
    const coordinator = new AgentCoordinator({
      store:store as never, codexManager:manager as never, onStateChange:() => {},
      getScheduleBridge:() => ({url:"http://localhost",token:"test"}),
      workspaceGrant:() => ({workspaceId:"other",label:"Design",authorizedUntil:Date.now()+60000}),
      workspaceSession:() => current,
    })
    const file = { id:crypto.randomUUID(),displayName:"offer.csv",size:2,kind:"file" as const,
      uploadDigest:"a".repeat(64), absolutePath:"/tmp/project/.stillon/uploads/offer.csv",
      relativePath:"./.stillon/uploads/offer.csv",contentUrl:"",mimeType:"text/csv" }
    const message = {...follow,content:"Review",attachments:[file],workspaceRequestId:grant}
    await coordinator.send({type:"chat.send",chatId:follow.chatId,provider:"codex",content:"Begin",model:follow.model},{schedules:true})
    await coordinator.enqueue(message,{schedules:true})
    expect(calls[0]).toContain(file.id)
    expect(coordinator.workspaceContext(follow.chatId)).toMatchObject({workspaceFiles:{grant,attachments:[file]}})
    const newer = {...file,id:crypto.randomUUID()}
    await coordinator.enqueue({...message,attachments:[newer],steer:false},{schedules:true})
    current = crypto.randomUUID()
    finishRun(runs[0]!)
    await waitFor(()=>runs.length === 2)
    expect(runs[1]!.content).not.toContain(newer.id)
    expect(coordinator.workspaceContext(follow.chatId)).not.toHaveProperty("workspaceFiles")
    await coordinator.enqueue({...message,workspaceRequestId:current,attachments:[newer],steer:false},{schedules:true})
    finishRun(runs[1]!)
    await waitFor(()=>runs.length === 3)
    expect(runs[2]!.content).toContain(newer.id)
    expect(coordinator.workspaceContext(follow.chatId)).toMatchObject({workspaceFiles:{grant:current,attachments:[newer]}})
    finishRun(runs[2]!)
  })

  test("serializes follow-ups and promotes one queued message without interrupting", async () => {
    const { coordinator, runs, store, calls } = await setup()
    const later = await enqueue(coordinator, "later")
    const chosen = await enqueue(coordinator, "chosen")
    await Promise.all(["one", "two"].map(content => coordinator.enqueue({ ...follow, content })))
    const command = { type: "message.steer", chatId: "chat-1", queuedMessageId: chosen } as const
    await Promise.all([coordinator.steer(command), coordinator.steer(command)])
    expect(calls).toEqual(["one", "two", "chosen"])
    expect(store.queuedMessages.map(m => m.id)).toEqual([later])
    expect(store.messages.filter(m => m.kind === "user_prompt" && m.steered)).toHaveLength(3)
    expect(runs[0]!.interruptCalls).toBe(0)
    expect(runs).toHaveLength(1)
    finishRun(runs[0]!)
    await waitFor(() => runs.length === 2)
    expect(runs[1]!.content).toContain("later")
    finishRun(runs[1]!)
  })

  test("lost replies stay held, while confirmed rejections can drain", async () => {
    const { coordinator, runs, store } = await setup(async text => {
      throw new Error(text === "unknown" ? "connection closed" : "no active turn")
    })
    await coordinator.enqueue({ ...follow, content: "unknown" })
    await coordinator.enqueue({ ...follow, content: "retry" })
    finishRun(runs[0]!)
    await waitFor(() => runs.length === 2)
    expect(runs[1]!.content).toContain("retry")
    finishRun(runs[1]!)
    await settle()
    expect(runs).toHaveLength(2)
    expect(store.queuedMessages[0]?.deliveryUnconfirmed).toBe(true)
  })

  test("a stale sender cannot steer the next run or change the active permissions", async () => {
    const { coordinator, calls, store, runs } = await setup()
    await coordinator.enqueue({ ...follow, content: "old", expectedRunId: "previous" })
    await coordinator.enqueue({ ...follow, content: "different permissions", permissionMode: "request" })
    expect(calls).toEqual([])
    expect(store.queuedMessages.map(m => m.content)).toEqual(["old", "different permissions"])
    expect(runs[0]!.interruptCalls).toBe(0)
    await coordinator.cancel("chat-1")
  })

  test("guests cannot edit owner-granted queued instructions", async () => {
    const { coordinator, store } = await setup()
    const id = await enqueue(coordinator, "owner instruction")
    store.queuedMessages[0].scheduleAccess = true
    await expect(coordinator.updateQueued({
      type: "message.updateQueued", chatId: "chat-1", queuedMessageId: id, content: "guest edit",
    }, false)).rejects.toThrow("cannot be edited")
    expect(store.queuedMessages[0].content).toBe("owner instruction")
    await coordinator.cancel("chat-1")
  })

  test("stop parks a pending second steer", async () => {
    const pending = gate()
    const { coordinator, store, calls } = await setup(() => pending.opened)
    const sends = ["one", "two"].map(content => coordinator.enqueue({ ...follow, content }))
    await waitFor(() => calls.length === 1)
    await coordinator.cancel("chat-1")
    pending.open()
    await Promise.all(sends)
    expect(calls).toEqual(["one"])
    expect(store.queuedMessages.map(m => m.content)).toEqual(["two"])
  })
})

describe("AgentCoordinator stop and queued-message override (#126)", () => {
  test("Stopping interrupts the run and keeps the queue parked", async () => {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    const queuedId = await enqueue(coordinator, "message-B")
    await coordinator.cancel("chat-1")
    await settle()

    expect(runs).toHaveLength(1)
    expect(runs[0]!.interruptCalls).toBe(1)
    expect(store.queuedMessages.map((message) => message.id)).toEqual([queuedId])
    expect(coordinator.getActiveStatuses().has("chat-1")).toBe(false)
  })

  test("↑ stops the run and starts the selected message once, ahead of the rest of the queue", async () => {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    const queuedB = await enqueue(coordinator, "message-B")
    const queuedC = await enqueue(coordinator, "message-C")

    const result = await coordinator.steer({ type: "message.steer", chatId: "chat-1", queuedMessageId: queuedC })

    expect(result).toEqual({ status: "started" })
    expect(runs[0]!.interruptCalls).toBe(1)
    expect(runs).toHaveLength(2)
    expect(runs[1]!.content).toContain("message-C")
    expect(store.queuedMessages.map((message) => message.id)).toEqual([queuedB])
    const interrupted = store.messages.filter((entry) => entry.kind === "interrupted")
    expect(interrupted).toHaveLength(1)
  })

  test("Stop during ↑ cleanup cancels the automatic restart and keeps the message", async () => {
    const stop = gate()
    const { manager, runs } = createFakeCodexRuns({ interrupt: () => stop.opened })
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    const queuedC = await enqueue(coordinator, "message-C")
    const steered = coordinator.steer({ type: "message.steer", chatId: "chat-1", queuedMessageId: queuedC })
    await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "stopping")
    expect(coordinator.getSteeringQueuedMessageId("chat-1")).toBe(queuedC)

    const cancelled = coordinator.cancel("chat-1")
    stop.open()
    await cancelled

    expect(await steered).toEqual({ status: "superseded" })
    await settle()
    expect(runs).toHaveLength(1)
    expect(store.queuedMessages.map((message) => message.id)).toEqual([queuedC])
    expect(coordinator.getSteeringQueuedMessageId("chat-1")).toBeNull()
  })

  test("a stop that cannot be confirmed blocks the thread, keeps new input, and recovers on retry", async () => {
    let attempts = 0
    const { manager, runs } = createFakeCodexRuns({
      interrupt: async () => {
        attempts += 1
        if (attempts === 1) throw new Error("process 4242 is still running after SIGKILL")
      },
    })
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    await expect(coordinator.cancel("chat-1")).rejects.toThrow(/could not be confirmed stopped.*4242/)
    expect(coordinator.getActiveStatuses().get("chat-1")).toBe("stop_failed")
    expect(coordinator.hasActiveWork()).toBe(true)
    expect(coordinator.activeWorkReasons()).toContain("stop-failed")

    // A correction sent now must not resume over the live writer, and must not be lost.
    await expect(coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "message-B",
      model: "gpt-5.4",
    })).rejects.toThrow(/saved in the queue/)
    expect(runs).toHaveLength(1)
    expect(store.queuedMessages.map((message) => message.content)).toEqual(["message-B"])

    // Stop again retries the stop; once it is confirmed the chat is free.
    await coordinator.cancel("chat-1")
    expect(coordinator.getActiveStatuses().has("chat-1")).toBe(false)
    expect(runs).toHaveLength(1)

    const result = await coordinator.steer({
      type: "message.steer",
      chatId: "chat-1",
      queuedMessageId: store.queuedMessages[0]!.id,
    })
    expect(result).toEqual({ status: "started" })
    expect(runs).toHaveLength(2)
    expect(runs[1]!.content).toContain("message-B")
  })

  test("an unresolved stop is reported as still stopping, never as done", async () => {
    const { manager, runs } = createFakeCodexRuns({ interrupt: () => new Promise<void>(() => {}) })
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      codexManager: manager as never,
      stopConfirmTimeoutMs: 50,
    })

    await startRunning(coordinator)
    await expect(coordinator.cancel("chat-1")).rejects.toThrow(/still stopping/)
    await expect(coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content: "message-B",
      model: "gpt-5.4",
    })).rejects.toThrow(/still stopping/)

    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(runs).toHaveLength(1)
    expect(coordinator.getActiveStatuses().get("chat-1")).toBe("stopping")
    expect(store.queuedMessages.map((message) => message.content)).toEqual(["message-B"])
  })

  test("a finished turn's queued follow-up waits until the previous process has exited", async () => {
    const exit = gate()
    const { manager, runs } = createFakeCodexRuns({
      close: (run) => (run === runs[0] ? exit.opened : undefined),
    })
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    await enqueue(coordinator, "message-B")
    finishRun(runs[0]!)
    await waitFor(() => store.turnFinishedCount === 1)
    await settle()
    expect(runs).toHaveLength(1)

    exit.open()
    await waitFor(() => runs.length === 2)
    expect(runs[1]!.content).toContain("message-B")
    expect(store.queuedMessages).toHaveLength(0)
  })

  test("a late ↑ for a message that already started on its own does not stop it", async () => {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    const queuedM = await enqueue(coordinator, "message-M")
    finishRun(runs[0]!)
    await waitFor(() => runs.length === 2)

    const result = await coordinator.steer({ type: "message.steer", chatId: "chat-1", queuedMessageId: queuedM })
    expect(result).toEqual({ status: "already_started" })
    expect(runs[1]!.interruptCalls).toBe(0)
    expect(runs).toHaveLength(2)
  })

  test("repeated ↑ for the same message starts it once", async () => {
    const stop = gate()
    const { manager, runs } = createFakeCodexRuns({ interrupt: () => stop.opened })
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    const queuedC = await enqueue(coordinator, "message-C")
    const first = coordinator.steer({ type: "message.steer", chatId: "chat-1", queuedMessageId: queuedC })
    const second = coordinator.steer({ type: "message.steer", chatId: "chat-1", queuedMessageId: queuedC })
    stop.open()

    expect(await first).toEqual({ status: "started" })
    expect(await second).toEqual({ status: "started" })
    expect(runs).toHaveLength(2)
    expect(store.messages.filter((entry) => entry.kind === "interrupted")).toHaveLength(1)
  })

  test("enqueue on an idle chat starts the message", async () => {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await enqueue(coordinator, "message-M")
    await waitFor(() => runs.length === 1)
    expect(runs[0]!.content).toContain("message-M")
    expect(store.queuedMessages).toHaveLength(0)
  })

  test("enqueue after Stop stays parked until the user continues", async () => {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    await coordinator.cancel("chat-1")
    await enqueue(coordinator, "message-M")
    await settle()

    expect(runs).toHaveLength(1)
    expect(store.queuedMessages.map((message) => message.content)).toEqual(["message-M"])
  })

  test("a delayed participant stop targets its observed run and cannot cancel the next run", async () => {
    const { manager, runs } = createFakeCodexRuns()
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })
    await startRunning(coordinator)
    const firstRun = coordinator.getActiveRunId("chat-1")!
    expect(firstRun).toBeString()
    await coordinator.cancel("chat-1", { runId: firstRun })
    await coordinator.send({ type: "chat.send", chatId: "chat-1", provider: "codex", content: "Second participant's run", model: "gpt-5.4" })
    const secondRun = coordinator.getActiveRunId("chat-1")!
    expect(secondRun).not.toBe(firstRun)
    await coordinator.cancel("chat-1", { runId: firstRun })
    expect(coordinator.getActiveRunId("chat-1")).toBe(secondRun)
    expect(runs).toHaveLength(2)
    await coordinator.cancel("chat-1", { runId: secondRun })
    expect(coordinator.getActiveRunId("chat-1")).toBeNull()
  })

  test("sends racing a stop start exactly one run; the rest are queued", async () => {
    const stop = gate()
    const { manager, runs } = createFakeCodexRuns({ interrupt: () => stop.opened })
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {}, codexManager: manager as never })

    await startRunning(coordinator)
    const cancelled = coordinator.cancel("chat-1")
    await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "stopping")
    const sends = ["message-B", "message-C"].map((content) => coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "codex",
      content,
      model: "gpt-5.4",
    }))
    await settle()
    expect(runs).toHaveLength(1)

    stop.open()
    await cancelled
    const results = await Promise.all(sends)
    expect(runs).toHaveLength(2)
    expect(results.filter((result) => "queued" in result && result.queued)).toHaveLength(1)
    expect(store.queuedMessages).toHaveLength(1)
  })
})

describe("AgentCoordinator claude integration", () => {
  test("isolates an automatic workspace interpretation from normal Claude sessions", async () => {
    const store = createFakeStore()
    const modes:boolean[] = []
    const prompts:string[] = []
    const coordinator = new AgentCoordinator({
      store:store as never, onStateChange:()=>{},
      startClaudeSession: async args => {
        modes.push(!!args.reviewOnly)
        const events = new AsyncEventQueue<any>()
        return {provider:"claude",stream:events,getAccountInfo:async()=>null,
          interrupt:async()=>{},close:()=>events.close(),setModel:async()=>{},setPermissionMode:async()=>{},
          sendPrompt:async text=>{
            prompts.push(text)
            events.push({type:"transcript",entry:timestamped({kind:"result",subtype:"success",isError:false,durationMs:0,result:"done"})})
          },
        }
      },
    })
    const send=()=>coordinator.send({type:"chat.send",chatId:"chat-1",provider:"claude",content:"Example"})
    try {
      await send()
      await waitFor(()=>store.turnFinishedCount===1)
      await coordinator.reviewDelivery("chat-1",crypto.randomUUID(),{taskId:"worker",label:"B",text:"Missing index"},()=>true)
      await waitFor(()=>store.turnFinishedCount===2)
      await send()
      await waitFor(()=>store.turnFinishedCount===3)
      expect(modes).toEqual([false,true,false])
      expect(prompts[0]).toBe("Example")
      expect(prompts[2]).toBe("Example")
      expect(prompts[1]).toContain("Missing index")
      expect(prompts[1]).not.toContain("<stillon-workspaces>")
    } finally { await coordinator.shutdown() }
  })

  test("passes a newly configured Claude model to the session instead of falling back to a bundled model", async () => {
    applyServerClaudeModelPolicy({ models: [{ id: "claude-new-model", label: "New model", supportsEffort: false }], defaultModel: "claude-new-model" })
    const store = createFakeStore()
    const events = new AsyncEventQueue<any>()
    let actualModel: string | undefined
    const coordinator = new AgentCoordinator({ store: store as never, onStateChange: () => {},
      startClaudeSession: async (args) => {
        actualModel = args.model
        return { provider: "claude", stream: events, getAccountInfo: async () => null,
          interrupt: async () => {}, close: () => events.close(), setModel: async () => {}, setPermissionMode: async () => {},
          sendPrompt: async () => { events.push({ type: "transcript", entry: timestamped({ kind: "result", subtype: "success", isError: false, durationMs: 0, result: "done" }) }) },
        }
      },
    })
    try {
      await coordinator.send({ type: "chat.send", chatId: "chat-1", provider: "claude", content: "Example", model: "claude-new-model" })
      await waitFor(() => store.turnFinishedCount === 1)
      expect(actualModel).toBe("claude-new-model")
    } finally { await coordinator.shutdown(); applyServerClaudeModelPolicy(BUNDLED_CLAUDE_MODEL_POLICY) }
  })

  test("reuses a persistent Claude session across turns", async () => {
    const events = new AsyncEventQueue<any>()
    const startSessionCalls: Array<{
      model: string
      planMode: boolean
      sessionToken: string | null
      environment: NodeJS.ProcessEnv
      claudeExecutable?: string
    }> = []
    const prompts: string[] = []

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      getEnvironment: () => ({
        HTTPS_PROXY: "http://127.0.0.1:7890",
        CLAUDE_EXECUTABLE: "/opt/claude/bin/claude",
      }),
      startClaudeSession: async (args) => {
        startSessionCalls.push({
          model: args.model,
          planMode: args.planMode,
          sessionToken: args.sessionToken,
          environment: args.environment,
          claudeExecutable: args.claudeExecutable,
        })

        return {
          provider: "claude",
          stream: events,
          getAccountInfo: async () => null,
          interrupt: async () => {},
          close: () => {},
          setModel: async () => {},
          setPermissionMode: async () => {},
          sendPrompt: async (content: string) => {
            prompts.push(content)
            if (prompts.length === 1) {
              events.push({ type: "session_token" as const, sessionToken: "claude-session-1" })
              events.push({
                type: "transcript" as const,
                entry: timestamped({
                  kind: "system_init",
                  provider: "claude",
                  model: "claude-opus-4-1",
                  tools: [],
                  agents: [],
                  slashCommands: [],
                  mcpServers: [],
                }),
              })
            }
            events.push({
              type: "transcript" as const,
              entry: timestamped({
                kind: "result",
                subtype: "success",
                isError: false,
                durationMs: 0,
                result: "done",
              }),
            })
          },
        }
      },
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "claude",
      content: "start background task",
      model: "claude-opus-4-8",
      modelOptions: { claude: { reasoningEffort: "low", contextWindow: "1m" } },
      permissionMode: "bypassPermissions",
    })
    await waitFor(() => store.turnFinishedCount === 1)

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "claude",
      content: "check task output",
      model: "claude-opus-4-8",
      modelOptions: { claude: { reasoningEffort: "low", contextWindow: "1m" } },
      permissionMode: "bypassPermissions",
    })
    await waitFor(() => store.turnFinishedCount === 2)

    expect(startSessionCalls).toHaveLength(1)
    expect(startSessionCalls[0]?.planMode).toBe(false)
    expect(startSessionCalls[0]?.sessionToken).toBeNull()
    expect(startSessionCalls[0]?.environment.HTTPS_PROXY).toBe("http://127.0.0.1:7890")
    expect(startSessionCalls[0]?.claudeExecutable).toBe("/opt/claude/bin/claude")
    expect(prompts).toEqual(["start background task", "check task output"])
    expect(store.chat.sessionToken).toBe("claude-session-1")
    expect(store.chat.lastTurnPreferences).toEqual({
      provider: "claude",
      model: "claude-opus-4-8",
      modelOptions: { reasoningEffort: "low", contextWindow: "1m" },
      permissionMode: "bypassPermissions",
    })

    events.close()
  })

  test("Claude final results clear running state without using draining mode", async () => {
    const events = new AsyncEventQueue<any>()

    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      startClaudeSession: async () => ({
        provider: "claude",
        stream: events,
        getAccountInfo: async () => null,
        interrupt: async () => {},
        close: () => {},
        setModel: async () => {},
        setPermissionMode: async () => {},
        sendPrompt: async () => {
          events.push({
            type: "transcript" as const,
            entry: timestamped({
              kind: "system_init",
              provider: "claude",
              model: "claude-opus-4-1",
              tools: [],
              agents: [],
              slashCommands: [],
              mcpServers: [],
            }),
          })
          events.push({
            type: "transcript" as const,
            entry: timestamped({
              kind: "result",
              subtype: "success",
              isError: false,
              durationMs: 0,
              result: "done",
            }),
          })
        },
      }),
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "claude",
      content: "run something",
      model: "claude-opus-4-1",
    })

    await waitFor(() => store.turnFinishedCount === 1)
    expect(coordinator.getActiveStatuses().has("chat-1")).toBe(false)
    expect(coordinator.getDrainingChatIds().has("chat-1")).toBe(false)

    events.close()
  })

  test("Claude steer interrupts the active run and immediately sends the steered message", async () => {
    const events = new AsyncEventQueue<any>()
    const prompts: string[] = []

    const store = createFakeStore()
    await store.enqueueMessage("chat-1", {
      id: "queued-1",
      content: "queued follow up",
      attachments: [],
      provider: "claude",
      model: "claude-opus-4-1",
      planMode: false,
    })

    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      startClaudeSession: async () => ({
        provider: "claude",
        stream: events,
        getAccountInfo: async () => null,
        interrupt: async () => {},
        close: () => {},
        setModel: async () => {},
        setPermissionMode: async () => {},
        sendPrompt: async (content: string) => {
          prompts.push(content)
        },
      }),
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "claude",
      content: "first prompt",
      model: "claude-opus-4-1",
    })

    expect(prompts).toEqual(["first prompt"])
    await coordinator.steer({
      type: "message.steer",
      chatId: "chat-1",
      queuedMessageId: "queued-1",
    })

    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toEqual("first prompt")
    expect(prompts[1]).toContain("queued follow up")
    expect(prompts[1]).toContain("<system-message>")
    expect(prompts[1]).toContain("</system-message>")
    expect(store.messages.some((entry) => entry.kind === "interrupted")).toBe(true)

    events.push({
      type: "transcript" as const,
      entry: timestamped({
        kind: "interrupted",
      }),
    })
    expect(coordinator.getActiveStatuses().get("chat-1")).toBe("running")

    events.close()
  })

  test("uses Claude forkSession when starting a forked chat", async () => {
    const startSessionCalls: Array<{ sessionToken: string | null; forkSession: boolean }> = []
    const events = new AsyncEventQueue<any>()
    const store = createFakeStore()
    store.chat.provider = "claude"
    store.chat.pendingForkSessionToken = "claude-parent-1"

    const coordinator = new AgentCoordinator({
      store: store as never,
      onStateChange: () => {},
      startClaudeSession: async (args) => {
        startSessionCalls.push({
          sessionToken: args.sessionToken,
          forkSession: args.forkSession,
        })

        return {
          provider: "claude",
          stream: events,
          getAccountInfo: async () => null,
          interrupt: async () => {},
          close: () => {},
          setModel: async () => {},
          setPermissionMode: async () => {},
          sendPrompt: async () => {
            events.push({ type: "session_token" as const, sessionToken: "claude-fork-1" })
            events.push({
              type: "transcript" as const,
              entry: timestamped({
                kind: "system_init",
                provider: "claude",
                model: "claude-opus-4-1",
                tools: [],
                agents: [],
                slashCommands: [],
                mcpServers: [],
              }),
            })
            events.push({
              type: "transcript" as const,
              entry: timestamped({
                kind: "result",
                subtype: "success",
                isError: false,
                durationMs: 0,
                result: "done",
              }),
            })
          },
        }
      },
    })

    await coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "claude",
      content: "branch this",
      model: "claude-opus-4-1",
    })

    await waitFor(() => store.turnFinishedCount === 1)

    expect(startSessionCalls).toEqual([{
      sessionToken: "claude-parent-1",
      forkSession: true,
    }])
    expect(store.chat.pendingForkSessionToken).toBeNull()
    events.close()
  })

  describe("turns Claude starts on its own", () => {
    const initEntry = () => timestamped({
      kind: "system_init",
      provider: "claude",
      model: "claude-opus-4-8",
      tools: [],
      agents: [],
      slashCommands: [],
      mcpServers: [],
    })
    const resultEntry = (result: string) => timestamped({
      kind: "result",
      subtype: "success",
      isError: false,
      durationMs: 0,
      result,
    })

    function createSelfStartingCoordinator() {
      const events = new AsyncEventQueue<any>()
      const prompts: string[] = []
      const store = createFakeStore()
      const coordinator = new AgentCoordinator({
        store: store as never,
        onStateChange: () => {},
        startClaudeSession: async () => ({
          provider: "claude",
          stream: events,
          getAccountInfo: async () => null,
          interrupt: async () => {},
          close: () => {},
          setModel: async () => {},
          setPermissionMode: async () => {},
          sendPrompt: async (content: string) => {
            prompts.push(content)
            events.push({ type: "transcript" as const, entry: initEntry() })
            // Only the first prompt finishes right away; later turns end when the test says so.
            if (prompts.length === 1) events.push({ type: "transcript" as const, entry: resultEntry("waiting on a background task") })
          },
        }),
      })
      return { coordinator, events, prompts, store }
    }

    const sendToClaude = (coordinator: AgentCoordinator, content: string) => coordinator.send({
      type: "chat.send",
      chatId: "chat-1",
      provider: "claude",
      content,
      model: "claude-opus-4-8",
    })

    test("shows the chat as running until the self-started turn's result arrives", async () => {
      const { coordinator, events, store } = createSelfStartingCoordinator()
      try {
        await sendToClaude(coordinator, "merge when CI is green")
        await waitFor(() => store.turnFinishedCount === 1)
        expect(coordinator.getActiveStatuses().has("chat-1")).toBe(false)

        // The background task finishes and Claude resumes with no prompt from us.
        events.push({ type: "transcript", entry: initEntry() })
        await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "running")
        expect(store.turnStartedCount).toBe(2)

        events.push({ type: "transcript", entry: resultEntry("merged") })
        await waitFor(() => store.turnFinishedCount === 2)
        expect(coordinator.getActiveStatuses().has("chat-1")).toBe(false)
      } finally { await coordinator.shutdown() }
    })

    test("queues a message sent during a self-started turn and runs it after the result", async () => {
      const { coordinator, events, prompts, store } = createSelfStartingCoordinator()
      try {
        await sendToClaude(coordinator, "merge when CI is green")
        await waitFor(() => store.turnFinishedCount === 1)

        events.push({ type: "transcript", entry: initEntry() })
        await waitFor(() => coordinator.getActiveStatuses().get("chat-1") === "running")

        const queued = await sendToClaude(coordinator, "how is it going?")
        expect("queued" in queued && queued.queued).toBe(true)
        expect(prompts).toEqual(["merge when CI is green"])

        events.push({ type: "transcript", entry: resultEntry("merged") })
        await waitFor(() => prompts.length === 2)
        expect(prompts[1]).toBe("how is it going?")
        expect(store.queuedMessages).toHaveLength(0)
      } finally { await coordinator.shutdown() }
    })

    test("does not register a second turn for a turn started by our own prompt", async () => {
      const { coordinator, store } = createSelfStartingCoordinator()
      try {
        await sendToClaude(coordinator, "merge when CI is green")
        await waitFor(() => store.turnFinishedCount === 1)
        expect(store.turnStartedCount).toBe(1)
      } finally { await coordinator.shutdown() }
    })
  })
})

function createFakeStore() {
  const chat = {
    id: "chat-1",
    projectId: "project-1",
    title: "New Chat",
    provider: null as "claude" | "codex" | "deepseek" | "gemini" | "agy" | null,
    lastTurnPreferences: null as ChatTurnPreferences | null,
    planMode: false,
    sessionToken: null as string | null,
    pendingForkSessionToken: null as string | null,
  }
  const project = {
    id: "project-1",
    localPath: "/tmp/project",
  }
  return {
    chat,
    turnStartedCount: 0,
    turnFinishedCount: 0,
    messages: [] as TranscriptEntry[],
    queuedMessages: [] as any[],
    requireChat(chatId: string) {
      expect(chatId).toBe("chat-1")
      return chat
    },
    getChat(chatId: string) {
      expect(chatId).toBe("chat-1")
      return chat
    },
    getProject(projectId: string) {
      expect(projectId).toBe("project-1")
      return project
    },
    async hasMessages() {
      return this.messages.length > 0
    },
    async setChatProvider(_chatId: string, provider: "claude" | "codex" | "deepseek" | "gemini" | "agy") {
      chat.provider = provider
    },
    async setChatTurnPreferences(_chatId: string, preferences: ChatTurnPreferences) {
      chat.provider = preferences.provider
      chat.lastTurnPreferences = preferences
    },
    async setPlanMode(_chatId: string, planMode: boolean) {
      chat.planMode = planMode
    },
    async renameChat(_chatId: string, title: string) {
      chat.title = title
    },
    async appendMessage(_chatId: string, entry: TranscriptEntry) {
      this.messages.push(entry)
    },
    async recordTurnStarted() {
      this.turnStartedCount += 1
    },
    async recordTurnFinished() {
      this.turnFinishedCount += 1
    },
    async recordTurnFailed(): Promise<void> {
      throw new Error("Did not expect turn failure")
    },
    async recordTurnCancelled() {},
    async setSessionToken(_chatId: string, sessionToken: string | null) {
      chat.sessionToken = sessionToken
    },
    async setPendingForkSessionToken(_chatId: string, pendingForkSessionToken: string | null) {
      chat.pendingForkSessionToken = pendingForkSessionToken
    },
    async createChat() {
      return chat
    },
    async forkChat() {
      return {
        ...chat,
        id: "chat-fork-1",
        title: "Fork: New Chat",
        sessionToken: null,
        pendingForkSessionToken: chat.sessionToken ?? chat.pendingForkSessionToken,
      }
    },
    async enqueueMessage(_chatId: string, message: any) {
      const queuedMessage = {
        id: message.id ?? crypto.randomUUID(),
        workspaceRequestId: message.workspaceRequestId,
        scheduleAccess: message.scheduleAccess,
        content: message.content,
        attachments: message.attachments ?? [],
        createdAt: message.createdAt ?? Date.now(),
        provider: message.provider,
        model: message.model,
        modelOptions: message.modelOptions,
        permissionMode: message.permissionMode,
        planMode: message.planMode,
      }
      this.queuedMessages.push(queuedMessage)
      return queuedMessage
    },
    getQueuedMessages() {
      return [...this.queuedMessages]
    },
    getQueuedMessage(_chatId: string, queuedMessageId: string) {
      return this.queuedMessages.find((entry) => entry.id === queuedMessageId) ?? null
    },
    async updateQueuedMessage(_chatId: string, id: string, patch: object) {
      Object.assign(this.getQueuedMessage(_chatId, id), patch)
    },
    async removeQueuedMessage(_chatId: string, queuedMessageId: string) {
      this.queuedMessages = this.queuedMessages.filter((entry) => entry.id !== queuedMessageId)
    },
  }
}

describe("AgentCoordinator chat.send defaults for remote callers", () => {
  const providerDefaults = {
    claude: { model: "claude-opus-4-8", modelOptions: { reasoningEffort: "high", contextWindow: "200k" }, permissionMode: "acceptEdits" },
    codex: { model: "gpt-6-luna", modelOptions: { reasoningEffort: "low", fastMode: false }, permissionMode: "full" },
  } as never
  function setup(defaultProvider: "last_used" | "claude" | "codex" = "codex") {
    const codexManager = {
      async startSession() {},
      async startTurn(): Promise<HarnessTurn> {
        async function* stream() {
          yield { type: "transcript" as const, entry: timestamped({ kind: "result", subtype: "success", isError: false, durationMs: 0, result: "" }) }
        }
        return { provider: "codex", stream: stream(), interrupt: async () => {}, close: () => {} }
      },
    }
    const store = createFakeStore()
    const coordinator = new AgentCoordinator({
      store: store as never, onStateChange: () => {}, codexManager: codexManager as never,
      generateTitle: async () => ({ title: "t", usedFallback: false, failureMessage: null }),
      getChatDefaults: () => ({ defaultProvider, providerDefaults }),
    })
    const finished = async (count: number) => waitFor(() => store.turnFinishedCount >= count)
    return { store, coordinator, finished }
  }

  test("a new conversation follows Settings when nothing is specified", async () => {
    const { store, coordinator } = setup("codex")
    await coordinator.send({ type: "chat.send", chatId: "chat-1", content: "hi" })
    expect(store.chat.lastTurnPreferences).toMatchObject({ provider: "codex", model: "gpt-6-luna", modelOptions: { reasoningEffort: "low" }, permissionMode: "full" })
  })

  test("what the caller names wins and the rest still follows Settings", async () => {
    const { store, coordinator } = setup("codex")
    await coordinator.send({ type: "chat.send", chatId: "chat-1", content: "hi", effort: "xhigh" })
    expect(store.chat.lastTurnPreferences).toMatchObject({ provider: "codex", model: "gpt-6-luna", modelOptions: { reasoningEffort: "xhigh" } })
  })

  test("an existing conversation keeps its own model and effort", async () => {
    const { store, coordinator, finished } = setup("claude")
    await coordinator.send({ type: "chat.send", chatId: "chat-1", content: "one", provider: "codex", model: "gpt-6.3-astra", effort: "max" })
    await finished(1)
    await coordinator.send({ type: "chat.send", chatId: "chat-1", content: "two" })
    expect(store.chat.lastTurnPreferences).toMatchObject({ provider: "codex", model: "gpt-6.3-astra", modelOptions: { reasoningEffort: "max" } })
  })

  test("an existing conversation cannot be moved to another provider", async () => {
    const { store, coordinator, finished } = setup()
    await coordinator.send({ type: "chat.send", chatId: "chat-1", content: "one" })
    await finished(1)
    await expect(coordinator.send({ type: "chat.send", chatId: "chat-1", content: "two", provider: "claude" })).rejects.toThrow("already uses codex")
    expect(store.chat.provider).toBe("codex")
  })

  test("a queued message without settings follows Settings too", async () => {
    const { store, coordinator } = setup("codex")
    await coordinator.enqueue({ type: "message.enqueue", chatId: "chat-1", content: "later" })
    expect(store.queuedMessages[0]).toMatchObject({ provider: "codex", model: "gpt-6-luna", modelOptions: { codex: { reasoningEffort: "low" } } })
  })

  test("an add-on only receives saved choices it still offers", async () => {
    // Add-on models are whatever the person enabled, so a stored default can be a built-in placeholder.
    const catalog = { models: [{ id: "dsh:local/a", efforts: [{ id: "default" }] }, { id: "dsh:local/b", efforts: [{ id: "max" }] }], efforts: [] }
    const queue = async (saved: { model: string; effort: string }, named: { model?: string } = {}) => {
      const store = createFakeStore()
      const coordinator = new AgentCoordinator({
        store: store as never, onStateChange: () => {}, addons: { getCatalog: () => catalog } as never,
        getChatDefaults: () => ({ defaultProvider: "codex", providerDefaults: {
          deepseek: { model: saved.model, modelOptions: { reasoningEffort: saved.effort }, permissionMode: "request" },
        } as never }),
      })
      await coordinator.enqueue({ type: "message.enqueue", chatId: "chat-1", content: "later", provider: "deepseek", ...named })
      return store.queuedMessages[0]!
    }
    const placeholder = await queue({ model: "deepseek-flash", effort: "high" })
    expect(placeholder.model).toBeUndefined()
    expect(placeholder.modelOptions).toBeUndefined()
    expect(placeholder.permissionMode).toBe("request")
    expect(await queue({ model: "dsh:local/a", effort: "default" })).toMatchObject({ model: "dsh:local/a", modelOptions: { deepseek: { reasoningEffort: "default" } } })
    const switched = await queue({ model: "dsh:local/a", effort: "default" }, { model: "dsh:local/b" })
    expect(switched.model).toBe("dsh:local/b")
    expect(switched.modelOptions).toBeUndefined()
  })

  test("unknown models and unsupported efforts are rejected with the valid choices", async () => {
    const { store, coordinator } = setup()
    await expect(coordinator.send({ type: "chat.send", chatId: "chat-1", content: "hi", provider: "codex", model: "nope" })).rejects.toThrow("Available models: ")
    await expect(coordinator.send({ type: "chat.send", chatId: "chat-1", content: "hi", provider: "codex", model: "gpt-6-luna", effort: "ultra" })).rejects.toThrow("Available efforts: low, medium, high, xhigh, max")
    expect(store.chat.provider).toBeNull()
  })
})

test("Claude task events preserve identity and omit ambient work", () => {
  const base = { type: "system", task_id: "child-1", description: "Inspect" }
  for (const subtype of ["task_started", "task_progress", "task_notification"]) {
    expect(normalizeClaudeStreamMessage({ ...base, subtype, status: "completed" })).toMatchObject([
      { kind: "status", status: expect.stringContaining("child-1") },
    ])
    expect(normalizeClaudeStreamMessage({ ...base, subtype, ambient: true })).toEqual([])
  }
})

test("Claude refuses to replace a resumed session with an unexpected identity", async () => {
  const store = createFakeStore()
  store.chat.sessionToken = "saved"
  store.chat.provider = "claude"
  let failed = false
  store.recordTurnFailed = async () => { failed = true }
  const events = new AsyncEventQueue<any>()
  const coordinator = new AgentCoordinator({
    store: store as never, onStateChange: () => {},
    startClaudeSession: async () => ({
      provider: "claude", stream: events, getAccountInfo: async () => null,
      interrupt: async () => {}, close: () => events.close(), setModel: async () => {}, setPermissionMode: async () => {},
      sendPrompt: async () => { events.push({ type: "session_token", sessionToken: "wrong" }) },
    }),
  })
  try {
    await coordinator.send({ type: "chat.send", chatId: "chat-1", provider: "claude", content: "resume" })
    await waitFor(() => failed)
    expect(store.chat.sessionToken).toBe("saved")
    expect(store.turnFinishedCount).toBe(0)
  } finally { await coordinator.shutdown() }
})
