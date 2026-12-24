import { createTranscriptProcessor } from "./parseTranscript"
import { describe, expect, test } from "bun:test"
import { processTranscriptMessages } from "./parseTranscript"
import { getLatestToolIds } from "../app/derived"
import type { TranscriptEntry } from "../../shared/types"

function entry(partial: Omit<TranscriptEntry, "_id" | "createdAt">): TranscriptEntry {
  return {
    _id: crypto.randomUUID(),
    createdAt: Date.now(),
    ...partial,
  } as TranscriptEntry
}

describe("processTranscriptMessages", () => {
  test("hides Codex goal updates and clears while retaining other activity and chat text", () => {
    const process = createTranscriptProcessor()
    const transcript = [
      entry({ kind: "status", activityKey: "codex-goal", status: "Goal (active): demo" }),
      entry({ kind: "status", activityKey: "codex-goal", status: "Goal cleared" }),
      entry({ kind: "status", activityKey: "other", status: "Working" }),
      entry({ kind: "assistant_text", text: "Goal cleared" }),
    ]
    expect(process(transcript.slice(0, 1))).toEqual([])
    for (const messages of [process(transcript), processTranscriptMessages(structuredClone(transcript))]) {
      expect(messages.map(message => message.kind)).toEqual(["status", "assistant_text"])
    }
  })

  test("hides the textless abort result saved after a steered interrupt", () => {
    const process = createTranscriptProcessor()
    const transcript = [
      entry({ kind: "interrupted", hidden: true }),
      entry({ kind: "user_prompt", content: "Delete it instead" }),
      entry({ kind: "result", subtype: "error", isError: true, durationMs: 354864, result: undefined as unknown as string }),
      entry({ kind: "assistant_text", text: "Deleting it now." }),
      entry({ kind: "result", subtype: "error", isError: true, durationMs: 10, result: "" }),
    ]

    for (let pass = 0; pass < 2; pass += 1) {
      const messages = process(transcript)
      // The stale abort result is dropped; a later failure without an interrupt still shows.
      expect(messages.map((message) => message.kind)).toEqual(["interrupted", "user_prompt", "assistant_text", "result"])
      expect(messages[3]?.kind === "result" && messages[3].success).toBe(false)
    }
  })

  test("keeps error results that carry text after an interrupt", () => {
    const messages = processTranscriptMessages([
      entry({ kind: "interrupted" }),
      entry({ kind: "result", subtype: "error", isError: true, durationMs: 1, result: "Model request failed" }),
    ])
    expect(messages.map((message) => message.kind)).toEqual(["interrupted", "result"])
  })

  test("hydrates tool results onto prior tool calls", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "bash",
          toolName: "Bash",
          toolId: "tool-1",
          input: { command: "pwd" },
        },
      }),
      entry({
        kind: "tool_result",
        toolId: "tool-1",
        content: "/Users/example/Projects/stillon\n",
      }),
    ])

    expect(messages).toHaveLength(1)
    expect(messages[0]?.kind).toBe("tool")
    if (messages[0]?.kind !== "tool") throw new Error("unexpected message")
    expect(messages[0].result).toBe("/Users/example/Projects/stillon\n")
  })

  test("hydrates ask-user-question results with typed answers", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "ask_user_question",
          toolName: "AskUserQuestion",
          toolId: "tool-2",
          input: {
            questions: [{ question: "Provider?" }],
          },
        },
      }),
      entry({
        kind: "tool_result",
        toolId: "tool-2",
        content: { answers: { "Provider?": ["Codex"] } },
      }),
    ])

    expect(messages[0]?.kind).toBe("tool")
    if (messages[0]?.kind !== "tool") throw new Error("unexpected message")
    expect(messages[0].result).toEqual({ answers: { "Provider?": ["Codex"] } })
  })

  test("hydrates discarded prompt tool results", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "exit_plan_mode",
          toolName: "ExitPlanMode",
          toolId: "tool-3",
          input: {
            plan: "## Plan",
          },
        },
      }),
      entry({
        kind: "tool_result",
        toolId: "tool-3",
        content: { discarded: true },
      }),
    ])

    expect(messages[0]?.kind).toBe("tool")
    if (messages[0]?.kind !== "tool") throw new Error("unexpected message")
    expect(messages[0].result).toEqual({ discarded: true })
  })

  test("preserves attachments on hydrated user prompts", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "user_prompt",
        content: "Please inspect these.",
        attachments: [{
          id: "file-1",
          kind: "file",
          displayName: "spec.pdf",
          absolutePath: "/tmp/project/.kanna/uploads/spec.pdf",
          relativePath: "./.kanna/uploads/spec.pdf",
          contentUrl: "/api/projects/project-1/uploads/spec.pdf/content",
          mimeType: "application/pdf",
          size: 1234,
        }],
      }),
    ])

    expect(messages[0]?.kind).toBe("user_prompt")
    if (messages[0]?.kind !== "user_prompt") throw new Error("unexpected message")
    expect(messages[0].attachments).toHaveLength(1)
    expect(messages[0].attachments?.[0]?.relativePath).toBe("./.kanna/uploads/spec.pdf")
  })

  test("preserves context window update entries", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "context_window_updated",
        usage: {
          usedTokens: 126,
          totalProcessedTokens: 11_839,
          maxTokens: 258_400,
          compactsAutomatically: true,
        },
      }),
    ])

    expect(messages[0]?.kind).toBe("context_window_updated")
    if (messages[0]?.kind !== "context_window_updated") throw new Error("unexpected message")
    expect(messages[0].usage.maxTokens).toBe(258_400)
    expect(messages[0].usage.compactsAutomatically).toBe(true)
  })

  test("preserves structured Claude ask-user-question results when a later echoed tool result arrives", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "ask_user_question",
          toolName: "AskUserQuestion",
          toolId: "tool-3",
          input: {
            questions: [{ question: "Provider?" }],
          },
        },
      }),
      entry({
        kind: "tool_result",
        toolId: "tool-3",
        content: { answers: { "Provider?": ["Codex"] } },
      }),
      entry({
        kind: "tool_result",
        toolId: "tool-3",
        content: "User has answered your questions: \"Provider?\"=\"Codex\".",
        debugRaw: JSON.stringify({
          type: "user",
          tool_use_result: {
            questions: [{ question: "Provider?" }],
            answers: { "Provider?": "Codex" },
          },
        }),
      }),
    ])

    expect(messages[0]?.kind).toBe("tool")
    if (messages[0]?.kind !== "tool") throw new Error("unexpected message")
    expect(messages[0].result).toEqual({ answers: { "Provider?": ["Codex"] } })
  })
})

describe("getLatestToolIds", () => {
  test("returns the latest unresolved special tool ids", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "ask_user_question",
          toolName: "AskUserQuestion",
          toolId: "tool-1",
          input: {
            questions: [{ question: "Provider?" }],
          },
        },
      }),
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "todo_write",
          toolName: "TodoWrite",
          toolId: "tool-2",
          input: {
            todos: [{ content: "Implement adapter", status: "in_progress", activeForm: "Implementing adapter" }],
          },
        },
      }),
    ])

    expect(getLatestToolIds(messages)).toEqual({
      AskUserQuestion: messages[0]?.kind === "tool" ? messages[0].id : null,
      ExitPlanMode: null,
      TodoWrite: messages[1]?.kind === "tool" ? messages[1].id : null,
    })
  })

  test("ignores discarded special tools when choosing the latest active id", () => {
    const messages = processTranscriptMessages([
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "ask_user_question",
          toolName: "AskUserQuestion",
          toolId: "tool-1",
          input: {
            questions: [{ question: "Provider?" }],
          },
        },
      }),
      entry({
        kind: "tool_result",
        toolId: "tool-1",
        content: { discarded: true, answers: {} },
      }),
      entry({
        kind: "tool_call",
        tool: {
          kind: "tool",
          toolKind: "exit_plan_mode",
          toolName: "ExitPlanMode",
          toolId: "tool-2",
          input: {
            plan: "## Plan",
          },
        },
      }),
      entry({
        kind: "tool_result",
        toolId: "tool-2",
        content: { discarded: true },
      }),
    ])

    expect(getLatestToolIds(messages)).toEqual({
      AskUserQuestion: null,
      ExitPlanMode: null,
      TodoWrite: null,
    })
  })

  test("keeps async question metadata on assistant text", () => {
    const asyncQuestion = {
      threadId: "thread-1",
      originTurnId: "turn-1",
      providerItemId: "item-1",
      questions: [{ index: 0, title: "Which output format?", options: ["Markdown", "HTML"] }],
    }
    const messages = processTranscriptMessages([
      entry({ kind: "assistant_text", text: "Which output format?", asyncQuestion }),
      entry({ kind: "assistant_text", text: "Plain follow-up" }),
    ])

    expect(messages).toHaveLength(2)
    const question = messages[0]
    if (question?.kind !== "assistant_text") throw new Error("unexpected message")
    expect(question.asyncQuestion).toEqual(asyncQuestion)
    const plain = messages[1]
    if (plain?.kind !== "assistant_text") throw new Error("unexpected message")
    expect(plain.asyncQuestion).toBeUndefined()
  })
})


test("cached processing reuses unchanged entries and replaces same-ID content without mutating earlier results", () => {
  const process = createTranscriptProcessor()
  const first: any = { _id: "a", kind: "assistant_text", createdAt: 1, text: "before" }
  const call: any = { _id: "call", kind: "tool_call", createdAt: 2,
    tool: { kind: "tool", toolKind: "bash", toolName: "Bash", toolId: "tool", input: { command: "echo example" } } }
  const result: any = { _id: "result", kind: "tool_result", toolId: "tool", createdAt: 3, content: "first", isError: false }
  const a = process([first, call, result])
  const b = process([first, call, result, { ...first, _id: "b" }])
  expect(a[0]).toBe(b[0])
  expect(a[1]).toBe(b[1])
  const before = JSON.stringify(a)
  const c = process([{ ...first, text: "after" }, call, { ...result, content: "second" }])
  expect(c).toEqual(processTranscriptMessages([{ ...first, text: "after" }, call, { ...result, content: "second" }]))
  expect(c[0]).not.toBe(a[0])
  expect(c[1]).not.toBe(a[1])
  expect(JSON.stringify(a)).toBe(before)
})

test("streamed ACP Markdown stays together across cached snapshots", () => {
  const render = createTranscriptProcessor()
  const first = { kind: "assistant_text" as const, messageId: "acp:one", _id: "1", createdAt: 1, text: "**hel" }
  const next = { ...first, _id: "2", text: "lo**" }
  const partial = render([first])
  expect(render([first, next])).toMatchObject([{ text: "**hello**" }])
  expect(render([first, next])).toMatchObject([{ text: "**hello**" }])
  expect(partial).toMatchObject([{ text: "**hel" }])
  expect(render([first, { ...next, messageId: "acp:two" }])).toHaveLength(2)
})
