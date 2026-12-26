import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ProcessingMessage, workingLabel } from "../components/messages/ProcessingMessage"
import { CollapsedToolGroup } from "../components/messages/CollapsedToolGroup"
import type { HydratedTranscriptMessage } from "../../shared/types"
import {
  buildResolvedTranscriptRows,
  foldWorkRows,
  computeStableResolvedTranscriptRows,
  StillOnTranscript,
  type StableResolvedTranscriptRowsState,
} from "./StillOnTranscript"

const ROW_WRAPPER_CLASS = "mx-auto max-w-[800px] pb-5"

function renderTranscript(messages: HydratedTranscriptMessage[], isLoading = false) {
  return renderToStaticMarkup(
    <StillOnTranscript
      messages={messages}
      isLoading={isLoading}
      latestToolIds={{ AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null }}
      onOpenLocalLink={() => undefined}
      asyncQuestionResponses={[]}
      onAskUserQuestionSubmit={() => undefined}
      onAnswerAsyncQuestion={() => Promise.reject(new Error("not used"))}
      onExitPlanModeConfirm={() => undefined}
    />
  )
}

function countRowWrappers(html: string) {
  return html.split(ROW_WRAPPER_CLASS).length - 1
}

function createToolMessage(id: string, toolId = id): HydratedTranscriptMessage {
  return {
    id,
    kind: "tool",
    toolKind: "bash",
    toolName: "Bash",
    toolId,
    input: {
      command: `echo ${id}`,
      description: `Run ${id}`,
    },
    timestamp: new Date().toISOString(),
  }
}

describe("StillOnTranscript", () => {
  test("renders user attachment cards outside the user bubble", () => {
    const html = renderTranscript([
      {
        id: "user-1",
        kind: "user_prompt",
        content: "What are these files about?",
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
        timestamp: new Date().toISOString(),
      },
    ])

    expect(html).toContain("spec.pdf")
    expect(html).toContain("application/pdf")
    expect(html).toContain("What are these files about?")
  })

  test("renders uploaded image attachments using the server content URL", () => {
    const html = renderTranscript([
      {
        id: "user-2",
        kind: "user_prompt",
        content: "",
        attachments: [{
          id: "image-1",
          kind: "image",
          displayName: "mock.png",
          absolutePath: "/tmp/project/.kanna/uploads/mock.png",
          relativePath: "./.kanna/uploads/mock.png",
          contentUrl: "/api/projects/project-1/uploads/mock.png/content",
          mimeType: "image/png",
          size: 512,
        }],
        timestamp: new Date().toISOString(),
      },
    ])

    expect(html).toContain("/api/projects/project-1/uploads/mock.png/content")
    expect(html).toContain("mock.png")
    expect(html).toContain("max-h-[300px]")
    expect(html).toContain("min-w-[200px]")
  })

  test("renders images before file attachments and user text", () => {
    const html = renderTranscript([
      {
        id: "user-3",
        kind: "user_prompt",
        content: "Please review these.",
        attachments: [
          {
            id: "image-2",
            kind: "image",
            displayName: "mock.png",
            absolutePath: "/tmp/project/.kanna/uploads/mock.png",
            relativePath: "./.kanna/uploads/mock.png",
            contentUrl: "/api/projects/project-1/uploads/mock.png/content",
            mimeType: "image/png",
            size: 512,
          },
          {
            id: "file-2",
            kind: "file",
            displayName: "spec.pdf",
            absolutePath: "/tmp/project/.kanna/uploads/spec.pdf",
            relativePath: "./.kanna/uploads/spec.pdf",
            contentUrl: "/api/projects/project-1/uploads/spec.pdf/content",
            mimeType: "application/pdf",
            size: 1234,
          },
        ],
        timestamp: new Date().toISOString(),
      },
    ])

    expect(html).toContain("justify-end gap-3")
    expect(html).toContain("justify-end gap-2")
    expect(html).toContain("Please review these.")
  })

  test("hides steer system-message text and renders a steer icon left of the user bubble", () => {
    const html = renderTranscript([
      {
        id: "user-steer-1",
        kind: "user_prompt",
        content: `<system-message>
The user would like you to know the following. Please address the message as you see fit then continue with what you were doing
</system-message>

Please check the latest error first.`,
        steered: true,
        attachments: [],
        timestamp: new Date().toISOString(),
      },
    ])

    expect(html).not.toContain("The user would like you to know the following.")
    expect(html).toContain("Please check the latest error first.")
    expect(html).toContain('aria-label="Sent mid-turn"')
  })

  test("does not render wrappers for context window updates", () => {
    const html = renderTranscript([
      {
        id: "context-window-1",
        kind: "context_window_updated",
        usage: { usedTokens: 100, maxTokens: 1000, compactsAutomatically: false },
        timestamp: new Date().toISOString(),
      },
    ])

    expect(countRowWrappers(html)).toBe(0)
  })

  test("renders only the final status row", () => {
    const html = renderTranscript([
      {
        id: "status-1",
        kind: "status",
        status: "working",
        timestamp: new Date().toISOString(),
      },
      {
        id: "status-2",
        kind: "status",
        status: "done",
        timestamp: new Date().toISOString(),
      },
    ])

    expect(countRowWrappers(html)).toBe(1)
    expect(html).toContain("done")
    expect(html).not.toContain("working")
  })

  test("does not render a wrapper for results hidden by context cleared", () => {
    const html = renderTranscript([
      {
        id: "result-1",
        kind: "result",
        success: true,
        result: "Completed",
        durationMs: 100,
        timestamp: new Date().toISOString(),
      },
      {
        id: "context-cleared-1",
        kind: "context_cleared",
        timestamp: new Date().toISOString(),
      },
    ])

    expect(countRowWrappers(html)).toBe(1)
    expect(html).toContain("Context Cleared")
    expect(html).not.toContain("Completed")
  })

  test("does not render wrappers for short successful result rows", () => {
    const html = renderTranscript([
      {
        id: "result-short-1",
        kind: "result",
        success: true,
        cancelled: false,
        result: "Hey! 👋",
        durationMs: 2562,
        timestamp: new Date().toISOString(),
      },
    ])

    expect(countRowWrappers(html)).toBe(0)
  })

  test("renders wrappers for long successful result rows", () => {
    const html = renderTranscript([
      {
        id: "result-long-1",
        kind: "result",
        success: true,
        cancelled: false,
        result: "Done",
        durationMs: 61000,
        timestamp: new Date().toISOString(),
      },
    ])

    expect(countRowWrappers(html)).toBe(1)
  })

  test("does not render wrappers for duplicate system and account rows", () => {
    const html = renderTranscript([
      {
        id: "system-1",
        kind: "system_init",
        provider: "codex",
        model: "gpt-5",
        tools: [],
        agents: [],
        slashCommands: [],
        mcpServers: [],
        timestamp: new Date().toISOString(),
      },
      {
        id: "system-2",
        kind: "system_init",
        provider: "codex",
        model: "gpt-5",
        tools: [],
        agents: [],
        slashCommands: [],
        mcpServers: [],
        timestamp: new Date().toISOString(),
      },
      {
        id: "account-1",
        kind: "account_info",
        accountInfo: { email: "a@example.com", subscriptionType: "Pro" },
        timestamp: new Date().toISOString(),
      },
      {
        id: "account-2",
        kind: "account_info",
        accountInfo: { email: "a@example.com", subscriptionType: "Pro" },
        timestamp: new Date().toISOString(),
      },
    ])

    expect(countRowWrappers(html)).toBe(2)
  })

  test("renders one wrapper for visible transcript rows", () => {
    const html = renderTranscript([
      {
        id: "assistant-1",
        kind: "assistant_text",
        text: "Visible text",
        timestamp: new Date().toISOString(),
      },
    ])

    expect(countRowWrappers(html)).toBe(1)
    expect(html).toContain("Visible text")
  })

  test("keeps tool-group row ids stable when the grouped run grows", () => {
    const latestToolIds = { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null }
    const initialRows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      createToolMessage("tool-2"),
    ], {
      isLoading: true,
      latestToolIds,
    })
    const updatedRows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      createToolMessage("tool-2"),
      createToolMessage("tool-3"),
    ], {
      isLoading: true,
      latestToolIds,
    })

    expect(initialRows).toHaveLength(1)
    expect(updatedRows).toHaveLength(1)
    expect(initialRows[0]?.kind).toBe("tool-group")
    expect(updatedRows[0]?.kind).toBe("tool-group")
    expect(initialRows[0]?.id).toBe("tool-group:tool-1")
    expect(updatedRows[0]?.id).toBe("tool-group:tool-1")
  })

  test("groups collapsible tools across hidden context window updates", () => {
    const rows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      {
        id: "context-window-1",
        kind: "context_window_updated",
        usage: { usedTokens: 100, maxTokens: 1000, compactsAutomatically: false },
        timestamp: new Date().toISOString(),
      },
      createToolMessage("tool-2"),
    ], {
      isLoading: true,
      latestToolIds: { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null },
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe("tool-group")
    if (rows[0]?.kind !== "tool-group") throw new Error("unexpected row kind")
    expect(rows[0].messages.map((message) => message.id)).toEqual(["tool-1", "tool-2"])
  })

  test("groups collapsible tools across hidden non-final status rows", () => {
    const rows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      {
        id: "status-1",
        kind: "status",
        status: "working",
        timestamp: new Date().toISOString(),
      },
      createToolMessage("tool-2"),
      {
        id: "status-2",
        kind: "status",
        status: "done",
        timestamp: new Date().toISOString(),
      },
    ], {
      isLoading: true,
      latestToolIds: { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null },
    })

    expect(rows).toHaveLength(2)
    expect(rows[0]?.kind).toBe("tool-group")
    if (rows[0]?.kind !== "tool-group") throw new Error("unexpected row kind")
    expect(rows[0].messages.map((message) => message.id)).toEqual(["tool-1", "tool-2"])
    expect(rows[1]?.kind).toBe("single")
  })

  test("groups collapsible tools across hidden short result rows", () => {
    const rows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      {
        id: "result-short-1",
        kind: "result",
        success: true,
        cancelled: false,
        result: "Done",
        durationMs: 1000,
        timestamp: new Date().toISOString(),
      },
      createToolMessage("tool-2"),
    ], {
      isLoading: true,
      latestToolIds: { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null },
    })

    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe("tool-group")
    if (rows[0]?.kind !== "tool-group") throw new Error("unexpected row kind")
    expect(rows[0].messages.map((message) => message.id)).toEqual(["tool-1", "tool-2"])
  })

  test("does not group collapsible tools across visible transcript rows", () => {
    const rows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      {
        id: "assistant-1",
        kind: "assistant_text",
        text: "Visible text",
        timestamp: new Date().toISOString(),
      },
      createToolMessage("tool-2"),
    ], {
      isLoading: true,
      latestToolIds: { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null },
    })

    expect(rows).toHaveLength(3)
    expect(rows[0]?.kind).toBe("single")
    expect(rows[1]?.kind).toBe("single")
    expect(rows[2]?.kind).toBe("single")
  })

  test("renders grouped tools as expanded across rerenders while streaming when controlled", () => {
    const initialHtml = renderToStaticMarkup(
      <CollapsedToolGroup
        messages={[
          createToolMessage("tool-1"),
          createToolMessage("tool-2"),
        ]}
        isLoading
        expanded
        onExpandedChange={() => undefined}
      />
    )

    const updatedHtml = renderToStaticMarkup(
      <CollapsedToolGroup
        messages={[
          createToolMessage("tool-1"),
          createToolMessage("tool-2"),
          createToolMessage("tool-3"),
        ]}
        isLoading
        expanded
        onExpandedChange={() => undefined}
      />
    )

    expect(initialHtml).toContain("Run tool-1")
    expect(initialHtml).toContain("Run tool-2")
    expect(updatedHtml).toContain("Run tool-1")
    expect(updatedHtml).toContain("Run tool-2")
    expect(updatedHtml).toContain("Run tool-3")
  })

  test("reuses unchanged single row objects across streaming updates", () => {
    const latestToolIds = { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null }
    const previousRows = buildResolvedTranscriptRows([
      {
        id: "user-1",
        kind: "user_prompt",
        content: "Hello",
        timestamp: new Date().toISOString(),
      },
      {
        id: "assistant-1",
        kind: "assistant_text",
        text: "Response",
        timestamp: new Date().toISOString(),
      },
    ], {
      isLoading: true,
      latestToolIds,
    })
    const previousState: StableResolvedTranscriptRowsState = {
      byId: new Map(previousRows.map((row) => [row.id, row])),
      result: previousRows,
    }
    const nextRows = buildResolvedTranscriptRows([
      {
        id: "user-1",
        kind: "user_prompt",
        content: "Hello",
        timestamp: new Date().toISOString(),
      },
      {
        id: "assistant-1",
        kind: "assistant_text",
        text: "Response",
        timestamp: new Date().toISOString(),
      },
      createToolMessage("tool-1"),
    ], {
      isLoading: true,
      latestToolIds,
    })

    const stableState = computeStableResolvedTranscriptRows(nextRows, previousState)

    expect(stableState.result[0]).toBe(previousRows[0])
  })

  test("replaces a user row when attachment content changes", () => {
    const latestToolIds = { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null }
    const previousRows = buildResolvedTranscriptRows([
      {
        id: "user-attachment",
        kind: "user_prompt",
        content: "Check this",
        attachments: [{
          id: "file-1",
          kind: "file",
          displayName: "spec-a.pdf",
          absolutePath: "/tmp/spec-a.pdf",
          relativePath: "./spec-a.pdf",
          contentUrl: "/files/spec-a.pdf",
          mimeType: "application/pdf",
          size: 10,
        }],
        timestamp: new Date().toISOString(),
      },
    ], {
      isLoading: false,
      latestToolIds,
    })
    const previousState: StableResolvedTranscriptRowsState = {
      byId: new Map(previousRows.map((row) => [row.id, row])),
      result: previousRows,
    }
    const nextRows = buildResolvedTranscriptRows([
      {
        id: "user-attachment",
        kind: "user_prompt",
        content: "Check this",
        attachments: [{
          id: "file-1",
          kind: "file",
          displayName: "spec-b.pdf",
          absolutePath: "/tmp/spec-b.pdf",
          relativePath: "./spec-b.pdf",
          contentUrl: "/files/spec-b.pdf",
          mimeType: "application/pdf",
          size: 10,
        }],
        timestamp: new Date().toISOString(),
      },
    ], {
      isLoading: false,
      latestToolIds,
    })

    const stableState = computeStableResolvedTranscriptRows(nextRows, previousState)

    expect(stableState.result[0]).not.toBe(previousRows[0])
  })

  test("reuses unchanged tool-group rows across grouped run growth elsewhere", () => {
    const latestToolIds = { AskUserQuestion: null, ExitPlanMode: null, TodoWrite: null }
    const previousRows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      createToolMessage("tool-2"),
      {
        id: "assistant-1",
        kind: "assistant_text",
        text: "Done",
        timestamp: new Date().toISOString(),
      },
    ], {
      isLoading: true,
      latestToolIds,
    })
    const previousState: StableResolvedTranscriptRowsState = {
      byId: new Map(previousRows.map((row) => [row.id, row])),
      result: previousRows,
    }
    const nextRows = buildResolvedTranscriptRows([
      createToolMessage("tool-1"),
      createToolMessage("tool-2"),
      {
        id: "assistant-1",
        kind: "assistant_text",
        text: "Done",
        timestamp: new Date().toISOString(),
      },
      createToolMessage("tool-3"),
    ], {
      isLoading: true,
      latestToolIds,
    })

    const stableState = computeStableResolvedTranscriptRows(nextRows, previousState)

    expect(stableState.result[0]).toBe(previousRows[0])
  })
})

test("summary-only tools leave no rows or intermediate failure counts", () => {
  const html = renderTranscript([{ id: "one", timestamp: new Date().toISOString(), kind: "tool_summary",
    toolId: "call", toolKind: "bash", toolName: "Bash", summaryOnly: true, isError: true }])
  expect(html).not.toContain(ROW_WRAPPER_CLASS)
  expect(html).not.toContain("1 command")
  expect(html).not.toContain("1 failed")
  expect(html).not.toContain("Loading tool details")
  expect(html).not.toContain("<button")
})

test("long tasks return to Still on it between brief thinking cues", () => {
  expect(Array.from({ length: 7 }, (_, step) => workingLabel(step))).toEqual([
    "On it…", "Connecting the dots…", "Still on it…", "Still on it…",
    "Still thinking…", "Still on it…", "Still on it…",
  ])
  expect(workingLabel(19)).toBe(workingLabel(1))
})

test("research, writing and finishing cues need matching activity", () => {
  const search = {
    kind: "tool_summary", id: "1", toolId: "1", timestamp: "", toolKind: "web_search",
    toolName: "Search", summaryOnly: true, pending: true,
  } as const
  expect(workingLabel(1, search)).toBe("Looking into it…")
  expect(workingLabel(4, search)).toBe("Digging deeper…")
  expect(workingLabel(1, { ...search, pending: false })).toBe(workingLabel(1))
  expect(workingLabel(1, { ...search, hidden: true })).toBe(workingLabel(1))
  expect(workingLabel(1, { ...search, toolKind: "write_file" })).toBe("Taking shape…")
  const reply = { kind: "assistant_text", id: "2", timestamp: "", text: "Reply" } as const
  expect(workingLabel(2, reply)).toBe("Still on it…")
  expect(workingLabel(2, { ...reply, finalAnswer: true })).toBe("Finishing touches…")
})

test("working copy is reserved for active work and keeps actionable states explicit", () => {
  const render = (status: string) => renderToStaticMarkup(<ProcessingMessage status={status} />)
  const running = render("running")
  expect(running).toContain("working-label")
  expect(running).not.toContain("-top-2")
  expect(renderToStaticMarkup(<ProcessingMessage beforeQueue />)).toContain("-top-2")
  expect(running).toContain("animate-shiny-text")
  expect(render("waiting_for_user")).toContain("Waiting...")
  expect(render("stopping")).toContain("Stopping...")
  expect(render("stop_failed")).toContain("Click Stop to retry")
  expect(render("failed")).toContain("Failed")
  expect(render("failed")).not.toContain("working-label")
})

test("pending summaries create no empty space while the footer shows progress", () => {
  expect(buildResolvedTranscriptRows([{
    id: "pending", timestamp: new Date().toISOString(), kind: "tool_summary",
    toolId: "call", toolKind: "bash", toolName: "Bash", summaryOnly: true, pending: true,
  }], { isLoading: true, latestToolIds: {} })).toEqual([])
})

describe("work disclosure", () => {
  const timestamp = new Date().toISOString()
  const reply = (id: string): HydratedTranscriptMessage => ({ id, kind: "assistant_text", text: id, timestamp })
  const work = [reply("checking"), createToolMessage("cmd"), reply("verifying")]
  const result: HydratedTranscriptMessage = { id: "done", kind: "result", success: true, result: "", durationMs: 100, timestamp }
  function ids(messages: HydratedTranscriptMessage[], loading = false, expanded = {}) {
    const rows = buildResolvedTranscriptRows(messages, { isLoading: loading, latestToolIds: {} })
    return foldWorkRows(rows, messages, loading, expanded).map(row => row.id)
  }

  test("shows progress through the final answer and folds it only when the turn ends", () => {
    const messages: HydratedTranscriptMessage[] = [...work, { kind: "assistant_text", text: "Delivered", id: "answer", finalAnswer: true, timestamp }]
    expect(ids(work, true)).toEqual(["work:checking", "checking", "cmd", "verifying"])
    expect(ids(messages, true)).toEqual(["work:checking", "checking", "cmd", "verifying", "answer"])
    const active = renderTranscript(messages, true)
    expect(active).toContain('aria-expanded="true"')
    expect(active).toContain("verifying")
    expect(active).toContain("Delivered")
    expect(ids([...messages, result], true)).toEqual(["work:checking", "answer"])
    expect(ids(messages, false, { "work:checking": true })).toEqual(["work:checking", "checking", "cmd", "verifying", "answer"])
    const html = renderTranscript(messages)
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain("Delivered")
    expect(html).not.toContain("verifying")
  })

  test("keeps completed turns folded while a new one runs, including after a steer", () => {
    const messages: HydratedTranscriptMessage[] = [
      ...work, result, reply("earlier"), reply("previous"),
      { kind: "user_prompt", id: "user", content: "more", timestamp },
      reply("reading"), reply("searching"),
      { kind: "user_prompt", id: "steer", content: "one more", steered: true, timestamp },
      reply("writing"),
    ]
    expect(ids(messages, true)).toEqual([
      "work:checking", "verifying", "work:earlier", "previous", "user",
      "work:reading", "reading", "searching", "steer", "work:writing", "writing",
    ])
    expect(ids([...work, reply("delivered")])).toEqual(["work:checking", "delivered"])
  })

  test("respects a manual collapse during updates and resets live toggles on completion", () => {
    const rows = buildResolvedTranscriptRows(work, { isLoading: true, latestToolIds: {} })
    const group = foldWorkRows(rows, work, true, {})[0]
    if (group?.kind !== "work") throw new Error("expected a work group")
    const messages = [...work, reply("delivered")]
    expect(ids(messages, true, { [group.expansionKey]: false })).toEqual(["work:checking"])
    const reopened = { [group.expansionKey]: true }
    expect(ids(messages, true, reopened)).toContain("checking")
    expect(ids(messages, false, reopened)).toEqual(["work:checking", "delivered"])
    expect(ids([...messages, result, reply("next")], true, { ...reopened, "work:checking": true }))
      .toEqual(["work:checking", "checking", "cmd", "verifying", "delivered", "work:next", "next"])
  })

  test("leaves an older tool summary on demand and shows progress through live status changes", () => {
    const messages: HydratedTranscriptMessage[] = [
      { kind: "tool_summary", id: "old", toolId: "one", toolName: "Bash", toolKind: "bash", timestamp },
      result, reply("checking"), { kind: "status", id: "status", status: "Reading", timestamp },
    ]
    expect(ids(messages, true)).toEqual(["tool-group:old", "work:checking", "checking", "status"])
    expect(renderTranscript(messages, true)).not.toContain("Loading tool details")
  })

  test("expands live tool groups, including those inside progress, and keeps older tools closed", () => {
    const tools = [createToolMessage("one"), createToolMessage("two")]
    const active = renderTranscript(tools, true)
    expect(active).toContain('aria-expanded="true"')
    expect(active).toContain("Run one")
    expect(active).toContain("Run two")
    expect(renderTranscript([reply("start"), ...tools], true)).toContain("Run one")
    expect(renderTranscript([...tools, result, reply("new")], true)).not.toContain("Run one")
    expect(renderTranscript([...tools, reply("answer")])).not.toContain("Run one")
  })

  test("separates legacy replies at invisible results and user prompts", () => {
    expect(ids([...work, result, reply("next"), reply("second"),
      { kind: "user_prompt", id: "user", content: "more", timestamp }, reply("third")]))
      .toEqual(["work:checking", "verifying", "work:next", "second", "user", "third"])
  })

  test("keeps failed and interrupted work and interactive questions accessible", () => {
    expect(ids([...work, { ...result, success: false }])).toEqual(["checking", "cmd", "verifying", "done"])
    expect(ids([...work, { id: "stop", kind: "interrupted", timestamp }])).toEqual(["checking", "cmd", "verifying", "stop"])
    expect(ids([...work, { id: "ask", timestamp, kind: "tool", toolKind: "ask_user_question", toolName: "AskUserQuestion", toolId: "ask", input: { questions: [] } }], true)).toContain("ask")
  })

  test("keeps an async question outside the progress that follows it", () => {
    const question: HydratedTranscriptMessage = {
      id: "ask", timestamp, kind: "assistant_text", text: "Include receipts?",
      asyncQuestion: {
        threadId: "thread", originTurnId: "turn", providerItemId: "item",
        questions: [{ index: 0, title: "Include receipts?", options: ["Yes", "No"] }],
      },
    }
    const messages = [reply("intro"), question, reply("drafting"), reply("answer")]
    expect(ids(messages, true)).toEqual(["intro", "ask", "work:drafting", "drafting", "answer"])
    expect(ids([...messages, result])).toEqual(["intro", "ask", "work:drafting", "answer"])
  })
})
