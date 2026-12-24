import { afterEach, describe, expect, test } from "bun:test"
import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { homedir, tmpdir } from "node:os"
import type { TranscriptEntry } from "../shared/types"
import type { SnapshotFile } from "./events"
import { EventStore } from "./event-store"
import { getTranscriptMessagesSerializedBytes } from "./transcript-window"
import { deriveSidebarData } from "./read-models"

const originalRuntimeProfile = process.env.STILLON_RUNTIME_PROFILE
const tempDirs: string[] = []

afterEach(async () => {
  if (originalRuntimeProfile === undefined) {
    delete process.env.STILLON_RUNTIME_PROFILE
  } else {
    process.env.STILLON_RUNTIME_PROFILE = originalRuntimeProfile
  }

  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createTempDataDir() {
  const dir = await mkdtemp(join(tmpdir(), "stillon-event-store-"))
  tempDirs.push(dir)
  return dir
}

function entry(kind: "user_prompt" | "assistant_text", createdAt: number, extra: Record<string, unknown> = {}): TranscriptEntry {
  const base = { _id: `${kind}-${createdAt}`, createdAt }
  if (kind === "user_prompt") {
    return { ...base, kind, content: String(extra.content ?? "") }
  }
  return { ...base, kind, text: String(extra.content ?? extra.text ?? "") }
}

function toolCall(createdAt: number, toolId: string): TranscriptEntry {
  return {
    _id: `tool-call-${createdAt}`,
    kind: "tool_call",
    createdAt,
    tool: {
      kind: "tool",
      toolKind: "unknown_tool",
      toolName: "Example",
      toolId,
      input: { payload: {} },
    },
  }
}

function toolResult(createdAt: number, toolId: string, content: unknown): TranscriptEntry {
  return {
    _id: `tool-result-${createdAt}`,
    kind: "tool_result",
    createdAt,
    toolId,
    content,
  }
}

describe("EventStore", () => {
  test("uses the runtime profile for the default data dir", () => {
    process.env.STILLON_RUNTIME_PROFILE = "dev"

    const store = new EventStore()

    expect(store.dataDir).toBe(join(homedir(), ".stillon-dev", "data"))
  })

  test("migrates legacy snapshot and messages log transcripts into per-chat files", async () => {
    const dataDir = await createTempDataDir()
    const snapshotPath = join(dataDir, "snapshot.json")
    const messagesLogPath = join(dataDir, "messages.jsonl")
    const chatId = "chat-1"

    const snapshot: SnapshotFile = {
      v: 2,
      generatedAt: 10,
      projects: [{
        id: "project-1",
        localPath: "/tmp/project",
        title: "Project",
        createdAt: 1,
        updatedAt: 5,
      }],
      chats: [{
        id: chatId,
        projectId: "project-1",
        title: "Chat",
        createdAt: 1,
        updatedAt: 5,
        unread: false,
        provider: null,
        planMode: false,
        sessionToken: null,
        lastTurnOutcome: null,
      }],
      messages: [{
        chatId,
        entries: [
          entry("user_prompt", 100, { content: "hello" }),
        ],
      }],
    }

    await writeFile(snapshotPath, JSON.stringify(snapshot, null, 2), "utf8")
    await writeFile(messagesLogPath, `${JSON.stringify({
      v: 2,
      type: "message_appended",
      timestamp: 101,
      chatId,
      entry: entry("assistant_text", 101, { content: "world" }),
    })}\n`, "utf8")

    const store = new EventStore(dataDir)
    await store.initialize()

    const progress: string[] = []
    const migrated = await store.migrateLegacyTranscripts((message) => {
      progress.push(message)
    })

    expect(migrated).toBe(true)
    expect(progress.some((message) => message.includes("transcript migration detected"))).toBe(true)
    expect(progress.at(-1)).toContain("transcript migration complete")
    expect(await store.readAllMessages(chatId)).toEqual([
      entry("user_prompt", 100, { content: "hello" }),
      entry("assistant_text", 101, { text: "world" }),
    ])

    const migratedSnapshot = JSON.parse(await readFile(snapshotPath, "utf8")) as SnapshotFile
    expect(migratedSnapshot.messages).toBeUndefined()
    expect(await readFile(messagesLogPath, "utf8")).toBe("")
    expect(await readFile(join(dataDir, "transcripts", `${chatId}.jsonl`), "utf8")).toContain('"kind":"assistant_text"')
  })

  test("uses the same byte and tool-safe boundary before and after legacy migration", async () => {
    const dataDir = await createTempDataDir()
    const chatId = "chat-1"
    const entries = [
      entry("user_prompt", 100, { content: "oldest" }),
      toolCall(101, "tool-a"),
      toolResult(102, "tool-a", "界".repeat(2_000)),
      entry("assistant_text", 103, { text: "newest" }),
    ]
    const snapshot: SnapshotFile = {
      v: 2,
      generatedAt: 10,
      projects: [{
        id: "project-1",
        localPath: "/tmp/project",
        title: "Project",
        createdAt: 1,
        updatedAt: 5,
      }],
      chats: [{
        id: chatId,
        projectId: "project-1",
        title: "Chat",
        createdAt: 1,
        updatedAt: 5,
        unread: false,
        provider: null,
        planMode: false,
        sessionToken: null,
        lastTurnOutcome: null,
      }],
      messages: [{ chatId, entries }],
    }
    await writeFile(join(dataDir, "snapshot.json"), JSON.stringify(snapshot), "utf8")

    const store = new EventStore(dataDir)
    await store.initialize()
    const byteBudget = getTranscriptMessagesSerializedBytes([entries[3]!])
    const legacyPage = await store.getRecentMessagesPage(chatId, 40, byteBudget)

    await store.migrateLegacyTranscripts()
    const filePage = await store.getRecentMessagesPage(chatId, 40, byteBudget)

    expect(legacyPage.messages.map((message) => message._id)).toEqual(["assistant_text-103"])
    expect(filePage.messages.map((message) => message._id)).toEqual(
      legacyPage.messages.map((message) => message._id),
    )
    expect(filePage.hasOlder).toBe(legacyPage.hasOlder)
  })

  test("appends new transcript entries only to the per-chat transcript file", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    await store.appendMessage(chat.id, entry("user_prompt", 200, { content: "hello" }))
    await store.appendMessage(chat.id, entry("assistant_text", 201, { content: "world" }))
    await store.compact()

    expect(await store.readAllMessages(chat.id)).toEqual([
      entry("user_prompt", 200, { content: "hello" }),
      entry("assistant_text", 201, { text: "world" }),
    ])
    expect(await readFile(join(dataDir, "messages.jsonl"), "utf8")).toBe("")

    const snapshot = JSON.parse(await readFile(join(dataDir, "snapshot.json"), "utf8")) as SnapshotFile
    expect(snapshot.messages).toBeUndefined()
    expect(existsSync(join(dataDir, "transcripts", `${chat.id}.jsonl`))).toBe(true)
  })

  test("restores sidebar order after an unclean restart without compaction", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const older = await store.createChat(project.id)
    const newer = await store.createChat(project.id)
    const now = Date.now()
    await store.appendMessage(older.id, entry("user_prompt", now + 1))
    await store.appendMessage(newer.id, entry("user_prompt", now + 2))
    await store.appendMessage(older.id, entry("user_prompt", now + 3))
    await store.appendMessage(older.id, entry("assistant_text", now + 4))

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    expect(reloaded.getChat(older.id)?.lastMessageAt).toBe(now + 3)
    expect(reloaded.getChat(older.id)?.hasMessages).toBe(true)
    expect(deriveSidebarData(reloaded.state, new Map()).projectGroups[0]?.chats.map((chat) => chat.chatId))
      .toEqual([older.id, newer.id])
    expect(await reloaded.pruneStaleEmptyChats({ now: now + 60 * 60 * 1000 })).toEqual([])
  })

  test("recovers existing transcript activity newer than the saved snapshot", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    const now = Date.now()
    await store.appendMessage(chat.id, entry("user_prompt", now + 1))
    await store.compact()
    const snapshotPath = join(dataDir, "snapshot.json")
    const snapshot = JSON.parse(await readFile(snapshotPath, "utf8")) as SnapshotFile
    delete snapshot.chats[0]!.transcriptMetadataOffset
    await writeFile(snapshotPath, JSON.stringify(snapshot), "utf8")

    // Older releases persisted these entries without journaling their metadata.
    const transcriptPath = join(dataDir, "transcripts", `${chat.id}.jsonl`)
    await writeFile(transcriptPath, [
      entry("user_prompt", now + 1),
      entry("assistant_text", now + 2),
      entry("user_prompt", now + 3, { content: "中文新消息" }),
      entry("assistant_text", now + 4),
    ].map((value) => JSON.stringify(value)).join("\r\n"), "utf8")

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    expect(reloaded.getChat(chat.id)?.lastMessageAt).toBe(now + 3)
    const recoveredLog = await readFile(join(dataDir, "chats.jsonl"), "utf8")
    const again = new EventStore(dataDir)
    await again.initialize()
    expect(again.getChat(chat.id)?.lastMessageAt).toBe(now + 3)
    expect(await again.readAllMessages(chat.id)).toHaveLength(4)
    expect(await readFile(join(dataDir, "chats.jsonl"), "utf8")).toBe(recoveredLog)
  })

  test("recovers a prompt written before its metadata journal entry", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    const now = Date.now()
    await store.appendMessage(chat.id, entry("user_prompt", now + 1))
    await appendFile(join(dataDir, "transcripts", `${chat.id}.jsonl`),
      `${JSON.stringify(entry("assistant_text", now + 2))}\n${JSON.stringify(entry("user_prompt", now + 3))}\n`, "utf8")

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    expect(reloaded.getChat(chat.id)?.lastMessageAt).toBe(now + 3)
    expect(await reloaded.readAllMessages(chat.id)).toHaveLength(3)
  })

  test("keeps copied fork history from changing sidebar activity on restart", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const source = await store.createChat(project.id)
    await store.setChatProvider(source.id, "claude")
    await store.setSessionToken(source.id, "session-1")
    await store.appendMessage(source.id, entry("user_prompt", Date.now() + 1))
    const fork = await store.forkChat(source.id)

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    expect(reloaded.getChat(fork.id)?.lastMessageAt).toBeUndefined()
    expect(reloaded.getChat(fork.id)?.hasMessages).toBe(true)
    await reloaded.appendMessage(fork.id, entry("user_prompt", Date.now() + 2))
    const again = new EventStore(dataDir)
    await again.initialize()
    expect(again.getChat(fork.id)?.lastMessageAt).toBeDefined()
  })

  test("pages recent transcript history and older entries by cursor", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    for (let index = 1; index <= 5; index += 1) {
      await store.appendMessage(chat.id, entry(index % 2 === 0 ? "assistant_text" : "user_prompt", 200 + index, {
        content: `message-${index}`,
      }))
    }

    const recentPage = await store.getRecentMessagesPage(chat.id, 2)
    expect(recentPage.messages.map((message) => message._id)).toEqual(["assistant_text-204", "user_prompt-205"])
    expect(recentPage.hasOlder).toBe(true)
    expect(recentPage.olderCursor?.startsWith("h2.")).toBe(true)

    await store.appendMessage(chat.id, entry("assistant_text", 206, { content: "message-6" }))
    await store.appendMessage(chat.id, entry("user_prompt", 207, { content: "message-7" }))

    const olderPage = await store.getMessagesPageBefore(chat.id, recentPage.olderCursor!, 2)
    expect(olderPage.messages.map((message) => message._id)).toEqual(["assistant_text-202", "user_prompt-203"])
    expect(olderPage.hasOlder).toBe(true)
    expect(olderPage.olderCursor).not.toBeNull()
    expect(olderPage.revision).toBe(recentPage.revision)

    const oldestPage = await store.getMessagesPageBefore(chat.id, olderPage.olderCursor!, 2)
    expect(oldestPage.messages.map((message) => message._id)).toEqual(["user_prompt-201"])
    expect(oldestPage.hasOlder).toBe(false)
    expect(oldestPage.olderCursor).toBeNull()
  })

  test("persists queued messages across restart and removes promoted entries", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    const first = await store.enqueueMessage(chat.id, {
      content: "first queued",
      attachments: [],
      provider: "codex",
      model: "gpt-5.4",
    })
    const second = await store.enqueueMessage(chat.id, {
      content: "second queued",
      attachments: [],
      provider: "claude",
      model: "claude-sonnet-4-6",
    })

    expect(store.getQueuedMessages(chat.id).map((message) => message.content)).toEqual([
      "first queued",
      "second queued",
    ])

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    expect(reloaded.getQueuedMessages(chat.id).map((message) => message.content)).toEqual([
      "first queued",
      "second queued",
    ])

    await reloaded.removeQueuedMessage(chat.id, first.id)
    expect(reloaded.getQueuedMessages(chat.id).map((message) => message.id)).toEqual([second.id])
  })

  test("replays queue moves, edits and holds across a restart", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    await store.enqueueMessage(chat.id, { content: "first", attachments: [] })
    const second = await store.enqueueMessage(chat.id, { content: "second", attachments: [] })
    await store.updateQueuedMessage(chat.id, second.id, { move: "up" })
    await store.updateQueuedMessage(chat.id, second.id, { content: "edited" })
    await store.updateQueuedMessage(chat.id, second.id, { deliveryUnconfirmed: true })
    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    const queue = reloaded.getQueuedMessages(chat.id)
    expect(queue.map(item => item.content)).toEqual(["edited", "first"])
    expect(queue[0]?.deliveryUnconfirmed).toBe(true)
  })

  test("marks chats unread on completed turns and clears unread when marked read", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    expect(store.getChat(chat.id)?.unread).toBe(false)

    await store.recordTurnFinished(chat.id)
    expect(store.getChat(chat.id)?.unread).toBe(true)

    await store.setChatReadState(chat.id, false)
    expect(store.getChat(chat.id)?.unread).toBe(false)

    await store.recordTurnFailed(chat.id, "boom")
    expect(store.getChat(chat.id)?.unread).toBe(true)

    await store.recordTurnCancelled(chat.id)
    expect(store.getChat(chat.id)?.unread).toBe(true)

    await store.compact()

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    expect(reloaded.getChat(chat.id)?.unread).toBe(true)
  })

  test("preserves read state after a finished turn across restart", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    await store.recordTurnFinished(chat.id)
    await store.setChatReadState(chat.id, false)

    expect(store.getChat(chat.id)?.unread).toBe(false)

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()

    expect(reloaded.getChat(chat.id)?.unread).toBe(false)
  })

  test("preserves read state after a failed turn across restart", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    await store.recordTurnFailed(chat.id, "boom")
    await store.setChatReadState(chat.id, false)

    expect(store.getChat(chat.id)?.unread).toBe(false)

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()

    expect(reloaded.getChat(chat.id)?.unread).toBe(false)
  })

  test("prefers mark-read over turn completion when replay timestamps tie", async () => {
    const dataDir = await createTempDataDir()
    const chatsLogPath = join(dataDir, "chats.jsonl")
    const turnsLogPath = join(dataDir, "turns.jsonl")
    const projectId = "project-1"
    const chatId = "chat-1"
    const timestamp = 100

    await writeFile(chatsLogPath, [
      JSON.stringify({
        v: 2,
        type: "chat_created",
        timestamp,
        chatId,
        projectId,
        title: "Chat",
      }),
      JSON.stringify({
        v: 2,
        type: "chat_read_state_set",
        timestamp,
        chatId,
        unread: false,
      }),
      "",
    ].join("\n"), "utf8")
    await writeFile(turnsLogPath, [
      JSON.stringify({
        v: 2,
        type: "turn_finished",
        timestamp,
        chatId,
      }),
      "",
    ].join("\n"), "utf8")

    const store = new EventStore(dataDir)
    await store.initialize()

    expect(store.getChat(chatId)?.unread).toBe(false)
  })

  test("loads chats without unread from older snapshots as read", async () => {
    const dataDir = await createTempDataDir()
    const snapshotPath = join(dataDir, "snapshot.json")

    const snapshot = {
      v: 2,
      generatedAt: 10,
      projects: [{
        id: "project-1",
        localPath: "/tmp/project",
        title: "Project",
        createdAt: 1,
        updatedAt: 5,
      }],
      chats: [{
        id: "chat-1",
        projectId: "project-1",
        title: "Chat",
        createdAt: 1,
        updatedAt: 5,
        provider: null,
        planMode: false,
        sessionToken: null,
        lastTurnOutcome: null,
      }],
    }

    await writeFile(snapshotPath, JSON.stringify(snapshot, null, 2), "utf8")

    const store = new EventStore(dataDir)
    await store.initialize()

    expect(store.getChat("chat-1")?.unread).toBe(false)
  })

  test("isolates a corrupt snapshot and recovers chat history from event logs", async () => {
    const dataDir = await createTempDataDir()
    const projectId = "project-1"
    const chatId = "chat-1"
    const projectsLogPath = join(dataDir, "projects.jsonl")
    const chatsLogPath = join(dataDir, "chats.jsonl")

    await writeFile(join(dataDir, "snapshot.json"), "{not-json", "utf8")
    await writeFile(projectsLogPath, `${JSON.stringify({
      v: 2,
      type: "project_opened",
      timestamp: 1,
      projectId,
      localPath: "/tmp/project",
      title: "Project",
    })}\n`, "utf8")
    await writeFile(chatsLogPath, `${JSON.stringify({
      v: 2,
      type: "chat_created",
      timestamp: 2,
      chatId,
      projectId,
      title: "Recovered chat",
    })}\n`, "utf8")

    const originalWarn = console.warn
    console.warn = () => {}
    try {
      const store = new EventStore(dataDir)
      await store.initialize()

      expect(store.getProject(projectId)?.title).toBe("Project")
      expect(store.getChat(chatId)?.title).toBe("Recovered chat")
      expect(await readFile(projectsLogPath, "utf8")).toContain("project_opened")
      expect(await readFile(chatsLogPath, "utf8")).toContain("chat_created")
      expect((await readdir(dataDir)).some((name) => name.startsWith("snapshot.json.corrupt-"))).toBe(true)
    } finally {
      console.warn = originalWarn
    }
  })

  test("recovers a corrupt current snapshot from its retained predecessor and archived logs", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    await store.compact()

    await store.renameChat(chat.id, "Renamed after first snapshot")
    await store.compact()

    expect(existsSync(join(dataDir, "snapshot.json.bak"))).toBe(true)
    expect(await readFile(join(dataDir, "chats.jsonl.bak"), "utf8")).toContain("chat_renamed")
    await writeFile(join(dataDir, "snapshot.json"), "{not-json", "utf8")

    const originalWarn = console.warn
    console.warn = () => {}
    try {
      const recovered = new EventStore(dataDir)
      await recovered.initialize()

      expect(recovered.getChat(chat.id)?.title).toBe("Renamed after first snapshot")
    } finally {
      console.warn = originalWarn
    }
  })

  test("persists sidebar project order across restart and compaction", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const first = await store.openProject("/tmp/project-a")
    const second = await store.openProject("/tmp/project-b")

    await store.setSidebarProjectOrder([second.id, first.id])
    expect(store.getSidebarProjectOrder()).toEqual([second.id, first.id])
    expect(JSON.parse(await readFile(join(dataDir, "sidebar-order.json"), "utf8"))).toEqual([second.id, first.id])

    await store.compact()

    const snapshot = JSON.parse(await readFile(join(dataDir, "snapshot.json"), "utf8")) as SnapshotFile
    expect(snapshot.sidebarProjectOrder).toBeUndefined()

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()
    expect(reloaded.getSidebarProjectOrder()).toEqual([second.id, first.id])
  })

  test("renames a project sidebar title without changing project metadata or local path", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const projectPath = join(dataDir, "project")

    const project = await store.openProject(projectPath)
    await store.renameProjectSidebarTitle(project.id, "Sidebar Name")

    expect(store.getProject(project.id)?.title).toBe("project")
    expect(store.getProject(project.id)?.sidebarTitle).toBe("Sidebar Name")
    expect(store.getProject(project.id)?.localPath).toBe(projectPath)
    expect(store.state.projectIdsByPath.get(projectPath)).toBe(project.id)

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()

    expect(reloaded.getProject(project.id)?.title).toBe("project")
    expect(reloaded.getProject(project.id)?.sidebarTitle).toBe("Sidebar Name")
    expect(reloaded.getProject(project.id)?.localPath).toBe(projectPath)
    expect(reloaded.state.projectIdsByPath.get(projectPath)).toBe(project.id)

    await reloaded.renameProjectSidebarTitle(project.id, "")
    expect(reloaded.getProject(project.id)?.title).toBe("project")
    expect(reloaded.getProject(project.id)?.sidebarTitle).toBeUndefined()
    expect(reloaded.getProject(project.id)?.localPath).toBe(projectPath)
  })

  test("migrates legacy sidebar project order from existing snapshots and project logs", async () => {
    const dataDir = await createTempDataDir()
    const snapshotPath = join(dataDir, "snapshot.json")
    const projectsLogPath = join(dataDir, "projects.jsonl")

    const snapshot: SnapshotFile = {
      v: 2,
      generatedAt: 10,
      projects: [
        {
          id: "project-1",
          localPath: "/tmp/project-a",
          title: "Project A",
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: "project-2",
          localPath: "/tmp/project-b",
          title: "Project B",
          createdAt: 2,
          updatedAt: 2,
        },
      ],
      chats: [],
      sidebarProjectOrder: ["project-1"],
    }

    await writeFile(snapshotPath, JSON.stringify(snapshot, null, 2), "utf8")
    await writeFile(projectsLogPath, [
      JSON.stringify({
        v: 2,
        type: "sidebar_project_order_set",
        timestamp: 20,
        projectIds: ["project-2", "project-1"],
      }),
      "",
    ].join("\n"), "utf8")

    const store = new EventStore(dataDir)
    await store.initialize()

    expect(store.getSidebarProjectOrder()).toEqual(["project-2", "project-1"])
    expect(JSON.parse(await readFile(join(dataDir, "sidebar-order.json"), "utf8"))).toEqual(["project-2", "project-1"])
  })

  test("ignores an invalid sidebar order file without resetting store state", async () => {
    const dataDir = await createTempDataDir()
    const projectPath = join(dataDir, "project")
    await writeFile(join(dataDir, "sidebar-order.json"), "{not-json", "utf8")

    const originalWarn = console.warn
    console.warn = () => {}
    try {
      const store = new EventStore(dataDir)
      await store.initialize()

      const project = await store.openProject(projectPath)

      const reloaded = new EventStore(dataDir)
      await reloaded.initialize()

      expect(reloaded.getProject(project.id)?.localPath).toBe(projectPath)
      expect(reloaded.getSidebarProjectOrder()).toEqual([])
    } finally {
      console.warn = originalWarn
    }
  })

  test("prunes stale empty chats after thirty minutes", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    const staleNow = chat.createdAt + 30 * 60 * 1000

    const pruned = await store.pruneStaleEmptyChats({ now: staleNow })

    expect(pruned).toEqual([chat.id])
    expect(store.getChat(chat.id)).toBeNull()
  })

  test("does not prune recent empty chats", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    const pruned = await store.pruneStaleEmptyChats({ now: chat.createdAt + 30 * 60 * 1000 - 1 })

    expect(pruned).toEqual([])
    expect(store.getChat(chat.id)?.id).toBe(chat.id)
  })

  test("does not prune chats once they have transcript messages", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    await store.appendMessage(chat.id, entry("user_prompt", chat.createdAt + 1, { content: "hello" }))

    const pruned = await store.pruneStaleEmptyChats({ now: chat.createdAt + 30 * 60 * 1000 })

    expect(pruned).toEqual([])
    expect(store.getChat(chat.id)?.id).toBe(chat.id)
  })

  test("does not prune stale chats that are currently active", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    const pruned = await store.pruneStaleEmptyChats({
      now: chat.createdAt + 30 * 60 * 1000,
      activeChatIds: [chat.id],
    })

    expect(pruned).toEqual([])
    expect(store.getChat(chat.id)?.id).toBe(chat.id)
  })

  test("does not prune stale chats with protected draft state", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    const pruned = await store.pruneStaleEmptyChats({
      now: chat.createdAt + 30 * 60 * 1000,
      protectedChatIds: [chat.id],
    })

    expect(pruned).toEqual([])
    expect(store.getChat(chat.id)?.id).toBe(chat.id)
  })

  test("forks a chat with copied transcript and pending fork session token", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const source = await store.createChat(project.id)
    await store.setChatProvider(source.id, "claude")
    await store.setPlanMode(source.id, true)
    await store.setSessionToken(source.id, "session-1")
    await store.appendMessage(source.id, entry("user_prompt", source.createdAt + 1, { content: "analyze this" }))
    await store.appendMessage(source.id, entry("assistant_text", source.createdAt + 2, { text: "done" }))

    const forked = await store.forkChat(source.id)

    expect(forked.id).not.toBe(source.id)
    expect(forked.title).toBe("Fork: New Chat")
    expect(forked.provider).toBe("claude")
    expect(forked.planMode).toBe(true)
    expect(forked.sessionToken).toBeNull()
    expect(forked.pendingForkSessionToken).toBe("session-1")
    expect(forked.lastTurnOutcome).toBeNull()
    expect(forked.lastMessageAt).toBeUndefined()
    expect(await store.readAllMessages(forked.id)).toEqual(await store.readAllMessages(source.id))
  })

  test("persists normalized turn preferences across compaction and reload", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    await store.setChatTurnPreferences(chat.id, {
      provider: "codex",
      model: "gpt-5.6-luna",
      modelOptions: { reasoningEffort: "max", fastMode: true },
      permissionMode: "auto",
    })
    await store.compact()

    const reloaded = new EventStore(dataDir)
    await reloaded.initialize()

    expect(reloaded.getChat(chat.id)?.provider).toBe("codex")
    expect(reloaded.getChat(chat.id)?.lastTurnPreferences).toEqual({
      provider: "codex",
      model: "gpt-5.6-luna",
      modelOptions: { reasoningEffort: "max", fastMode: true },
      permissionMode: "auto",
    })
  })

  test("reopening a removed project restores its existing chats", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    await store.removeProject(project.id)
    expect(store.getProject(project.id)).toBeNull()

    const reopened = await store.openProject("/tmp/project")

    expect(reopened.id).toBe(project.id)
    expect(store.listChatsByProject(reopened.id).map((entry) => entry.id)).toEqual([chat.id])
  })

  test("archives chats without deleting their transcript", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()

    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    await store.appendMessage(chat.id, entry("user_prompt", chat.createdAt + 1, { content: "keep this" }))

    await store.archiveChat(chat.id)

    expect(store.getChat(chat.id)?.archivedAt).toBeNumber()
    expect(store.listChatsByProject(project.id)).toEqual([])
    expect((await store.readAllMessages(chat.id)).map((message) => message.kind)).toEqual(["user_prompt"])

    await store.unarchiveChat(chat.id)

    expect(store.getChat(chat.id)?.archivedAt).toBeUndefined()
    expect(store.listChatsByProject(project.id).map((entry) => entry.id)).toEqual([chat.id])
  })
})

describe("EventStore async question journal", () => {
  function response(chatId: string, overrides: Record<string, unknown> = {}) {
    return {
      schemaVersion: 1 as const,
      chatId,
      questionKey: JSON.stringify(["thread-1", "turn-1", "item-1"]),
      submissionId: "submission-1",
      answers: [{ index: 0, value: "HTML" }],
      status: "queued" as const,
      error: null,
      localMessageId: "queued-1",
      providerTurnId: null,
      createdAt: 1,
      updatedAt: 2,
      ...overrides,
    }
  }

  test("records, queries, and replays answers after a restart", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    const first = response(chat.id)
    await store.recordAsyncQuestionResponse(first)

    expect(store.getAsyncQuestionResponse(chat.id, first.questionKey)?.status).toBe("queued")
    expect(store.getAsyncQuestionResponseBySubmission(chat.id, "submission-1")?.localMessageId).toBe("queued-1")
    expect(store.listAsyncQuestionResponses(chat.id)).toHaveLength(1)

    const reopened = new EventStore(dataDir)
    await reopened.initialize()
    expect(reopened.getAsyncQuestionResponse(chat.id, first.questionKey)?.answers).toEqual([{ index: 0, value: "HTML" }])
    expect(reopened.getAsyncQuestionResponseBySubmission(chat.id, "submission-1")?.questionKey).toBe(first.questionKey)
  })

  test("keeps the newest record per question and every submission", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)

    await store.recordAsyncQuestionResponse(response(chat.id, { status: "submitting", updatedAt: 1 }))
    await store.recordAsyncQuestionResponse(response(chat.id, { status: "accepted", updatedAt: 3, providerTurnId: "turn-1" }))
    await store.recordAsyncQuestionResponse(response(chat.id, {
      submissionId: "submission-2",
      status: "delivery_unknown",
      updatedAt: 4,
    }))

    const latest = store.getAsyncQuestionResponse(chat.id, response(chat.id).questionKey)
    expect(latest?.status).toBe("delivery_unknown")
    expect(store.getAsyncQuestionResponseBySubmission(chat.id, "submission-1")?.status).toBe("accepted")
    expect(store.getAsyncQuestionResponseBySubmission(chat.id, "submission-2")?.status).toBe("delivery_unknown")
    expect(store.listAsyncQuestionResponses(chat.id)).toHaveLength(1)
  })

  test("drops journal records when the chat is deleted", async () => {
    const dataDir = await createTempDataDir()
    const store = new EventStore(dataDir)
    await store.initialize()
    const project = await store.openProject("/tmp/project")
    const chat = await store.createChat(project.id)
    await store.recordAsyncQuestionResponse(response(chat.id))

    await store.deleteChat(chat.id)

    expect(store.listAsyncQuestionResponses(chat.id)).toEqual([])
    expect(store.getAsyncQuestionResponseBySubmission(chat.id, "submission-1")).toBeNull()

    const reopened = new EventStore(dataDir)
    await reopened.initialize()
    expect(reopened.listAsyncQuestionResponses(chat.id)).toEqual([])
  })
})

test("chat pins survive log replay and compaction, stay workspace scoped and reject invalid writes", async () => {
  const dataDir = await createTempDataDir()
  const store = new EventStore(dataDir)
  await store.initialize()
  const project = await store.openProject("/tmp/pin-project")
  const other = await store.openProject("/tmp/other-project")
  const pinned = await store.createChat(project.id)
  const newer = await store.createChat(project.id)
  const separate = await store.createChat(other.id)
  await store.appendMessage(newer.id, entry("user_prompt", Date.now() + 100))
  await store.setChatPinned(pinned.id, true)
  const replayed = new EventStore(dataDir)
  await replayed.initialize()
  const sidebar = deriveSidebarData(replayed.state, new Map(), { nowMs: Date.now() + 48 * 3600_000 })
  const group = sidebar.projectGroups.find(group => group.groupKey === project.id)!
  expect(group.chats.map(chat => chat.chatId)).toEqual([pinned.id, newer.id])
  expect(group.previewChats.map(chat => chat.chatId)).toEqual([pinned.id])
  expect(group.defaultCollapsed).toBe(false)
  expect(sidebar.projectGroups.find(group => group.groupKey === other.id)!.chats[0]!.chatId).toBe(separate.id)
  await expect(replayed.setChatPinned(pinned.id, "false" as unknown as boolean)).rejects.toThrow()
  await expect(replayed.setChatPinned("missing", true)).rejects.toThrow()
  expect(replayed.getChat(pinned.id)!.pinned).toBe(true)
  await replayed.pruneStaleEmptyChats({ now: Date.now() + 365 * 24 * 3600_000, protectedChatIds: [newer.id, separate.id] })
  expect(replayed.getChat(pinned.id)!.deletedAt).toBeUndefined()
  await replayed.compact()
  const compacted = new EventStore(dataDir)
  await compacted.initialize()
  expect(compacted.getChat(pinned.id)!.pinned).toBe(true)
  await compacted.setChatPinned(pinned.id, false)
  const unpinned = new EventStore(dataDir)
  await unpinned.initialize()
  expect(unpinned.getChat(pinned.id)!.pinned).toBe(false)
  expect(deriveSidebarData(unpinned.state, new Map()).projectGroups.find(group => group.groupKey === project.id)!.chats[0]!.chatId).toBe(newer.id)
})

test("statistics serialize concurrent observations and survive paging, compaction, reload and cancellation", async () => {
  const dataDir = await createTempDataDir(), store = new EventStore(dataDir, () => "test")
  await store.initialize()
  const project = await store.openProject("/tmp/statistics-example", "Statistics example")
  const chat = await store.createChat(project.id)
  const e = (type: string, time: number, data = {}) => ({ type, time, data: { step: 1, ...data } })
  await Promise.all([
    store.recordStatistics(chat.id, { runId: "a", events: [e("step/start", 100)] }),
    store.recordStatistics(chat.id, { runId: "a", events: [e("assistant/message", 600, { stream: [{ type: "chunk", time: 200, chunk: { type: "text-delta", text: "a" } }], usage: { inputTokens: 10, outputTokens: 4 } }), e("step/end", 600)] }),
  ])
  await store.recordStatistics(chat.id, { runId: "b", events: [e("step/start", 700), e("tool/call", 710, { callId: "unfinished" })] })
  await store.recordTurnCancelled(chat.id)
  await store.recordTurnCancelled(chat.id) // repeated stop cannot count another step
  const before = structuredClone(store.requireChat(chat.id).statisticsState!)
  expect(before.snapshot.sessionStats).toMatchObject({ turns: 2, steps: 2, llmMs: 500, toolMs: 0 })
  expect(before.stats.openStep).toBeNull()
  expect(before.stats.pendingCalls).toEqual({})
  expect(before.snapshot.tokenUsage.outputTokens).toBe(4)
  await store.getRecentChatHistory(chat.id, 1)
  await store.compact()
  const restored = new EventStore(dataDir, () => "test"); await restored.initialize()
  expect(restored.requireChat(chat.id).statisticsState).toEqual(before)
  await restored.recordStatistics(chat.id, { runId: "c", usageOnly: true, events: [e("assistant/message", 800, { stream: [], usage: { inputTokens: 20, outputTokens: 6 } })] })
  expect(restored.requireChat(chat.id).statisticsState!.snapshot.tokenUsage.outputTokens).toBe(10)
  expect(restored.requireChat(chat.id).statisticsState!.snapshot.sessionStats.steps).toBe(2)
})

test("restart closes an abandoned model step once without inventing elapsed time", async () => {
  const root = await createTempDataDir(), store = new EventStore(root, () => "test")
  await store.initialize()
  const project = await store.openProject("/tmp/crash-statistics", "Example"), chat = await store.createChat(project.id)
  await store.recordStatistics(chat.id, { runId: "interrupted-process", events: [{ type: "step/start", time: 100, data: { step: 1 } }] })
  const restored = new EventStore(root, () => "test"); await restored.initialize()
  expect(restored.requireChat(chat.id).statisticsState!.snapshot.sessionStats).toMatchObject({ steps: 1, turns: 1, llmMs: 0, decodeMs: 0 })
  const again = new EventStore(root, () => "test"); await again.initialize()
  expect(again.requireChat(chat.id).statisticsState).toEqual(restored.requireChat(chat.id).statisticsState)
})

test("older sessions identify incomplete recorded usage until authoritative native counters arrive", async () => {
  const root = await createTempDataDir(), store = new EventStore(root, () => "test")
  await store.initialize()
  const project = await store.openProject("/tmp/older-statistics", "Example"), chat = await store.createChat(project.id)
  await store.recordTurnFinished(chat.id)
  await store.recordStatistics(chat.id, { runId: "new-observation", events: [] })
  expect(store.requireChat(chat.id).statisticsState?.snapshot.recordedSince).toBeNumber()
  await store.recordStatistics(chat.id, { runId: "new-observation", events: [], nativeTokenUsage: { uncachedInputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 } })
  expect(store.requireChat(chat.id).statisticsState?.snapshot.recordedSince).toBeUndefined()
})

test.each(["claude", "codex"] as const)("%s forks inherit context, tokens and timing across reload and nested forks", async provider => {
  const root = await createTempDataDir(), store = new EventStore(root, () => "test")
  await store.initialize()
  const project = await store.openProject("/tmp/fork-statistics", "Example"), source = await store.createChat(project.id)
  await store.setChatProvider(source.id, provider)
  await store.setSessionToken(source.id, "source-session")
  await store.appendMessage(source.id, entry("user_prompt", 100, { content: "Inherited context" }))
  await store.appendMessage(source.id, entry("assistant_text", 200, { text: "Inherited answer" }))
  const observation = (runId: string, inputTokens: number, native: number) => ({ runId,
    ...(provider === "codex" ? { nativeTokenUsage: { uncachedInputTokens: native, cacheReadTokens: native, cacheWriteTokens: 0, outputTokens: native } } : {}),
    events: [
      { type: "step/start", time: 100, data: { step: 1 } },
      { type: "assistant/message", time: 400, data: { step: 1, stream: [{ type: "chunk", time: 200, chunk: { type: "text-delta", text: "x" } }], usage: { inputTokens, cacheReadTokens: 3, cacheWriteTokens: 2, outputTokens: 4 } } },
      { type: "step/end", time: 400, data: { step: 1 } },
    ] })
  await store.recordStatistics(source.id, observation("parent", 1000, 10000))
  const parentBefore = structuredClone(store.requireChat(source.id).statisticsState)
  const fork = await store.forkChat(source.id)
  expect(fork.statisticsState?.scope).toBe("fork")
  expect(fork.statisticsState?.snapshot).toEqual(parentBefore!.snapshot)
  expect(fork.statisticsState?.stats).not.toBe(store.requireChat(source.id).statisticsState?.stats)
  const replay = new EventStore(root, () => "test")
  await replay.initialize()
  expect(replay.requireChat(fork.id).statisticsState).toEqual(fork.statisticsState)
  const base = parentBefore!.snapshot.tokenUsage
  expect(await store.readAllMessages(fork.id)).toEqual(await store.readAllMessages(source.id))
  expect(store.requireChat(source.id).statisticsState).toEqual(parentBefore)
  await store.setSessionToken(fork.id, "branch-session")
  await store.setPendingForkSessionToken(fork.id, null)
  await store.recordStatistics(fork.id, observation("branch-first", 10, 10010))
  await store.compact()
  const restored = new EventStore(root, () => "test"); await restored.initialize()
  expect(restored.requireChat(fork.id).statisticsState?.scope).toBe("fork")
  await restored.recordStatistics(fork.id, observation("branch-second", 20, 10030))
  expect(restored.requireChat(fork.id).statisticsState?.snapshot.tokenUsage).toEqual({ uncachedInputTokens: base.uncachedInputTokens + 30, cacheReadTokens: base.cacheReadTokens + 6, cacheWriteTokens: base.cacheWriteTokens + 4, outputTokens: base.outputTokens + 8 })
  expect(restored.requireChat(fork.id).statisticsState?.snapshot.sessionStats.steps).toBe(3)
  const nested = await restored.forkChat(fork.id)
  expect(nested.statisticsState?.snapshot).toEqual(restored.requireChat(fork.id).statisticsState?.snapshot)
  await restored.recordStatistics(nested.id, observation("nested-first", 5, 10035))
  expect(restored.requireChat(nested.id).statisticsState?.snapshot.tokenUsage.uncachedInputTokens).toBe(base.uncachedInputTokens + 35)
  expect(restored.requireChat(fork.id).statisticsState?.snapshot.tokenUsage.uncachedInputTokens).toBe(base.uncachedInputTokens + 30)
  expect(restored.requireChat(source.id).statisticsState).toEqual(parentBefore)
})

test("debug statistics enroll only sessions created while enabled and never write while off", async () => {
  const root = await createTempDataDir()
  let enabled = false
  const store = new EventStore(root, () => enabled ? "test" : null)
  await store.initialize()
  const project = await store.openProject("/tmp/debug-statistics", "Debug statistics")
  const old = await store.createChat(project.id)
  const observation = { runId: "debug", events: [{ type: "assistant/message", time: 100, data: { turn: 1, step: 1, stream: [], usage: { inputTokens: 10, outputTokens: 4 } } }] }
  const log = () => readFile(join(root, "chats.jsonl"), "utf8")
  let before = await log()
  await store.recordStatistics(old.id, observation)
  expect(await log()).toBe(before)
  enabled = true
  await store.recordStatistics(old.id, observation)
  expect(await log()).toBe(before)
  expect(store.requireChat(old.id).statisticsState).toBeUndefined()
  const fresh = await store.createChat(project.id)
  await store.recordStatistics(fresh.id, observation)
  expect(store.requireChat(fresh.id).statisticsState?.snapshot.tokenUsage.outputTokens).toBe(4)
  enabled = false
  before = await log()
  await store.recordStatistics(fresh.id, { ...observation, runId: "disabled" })
  expect(await log()).toBe(before)
  expect(store.requireChat(fresh.id).statisticsState?.snapshot.tokenUsage.outputTokens).toBe(4)
  const disabled = await store.createChat(project.id)
  await store.compact()
  enabled = true
  const restored = new EventStore(root, () => enabled ? "test" : null)
  await restored.initialize()
  expect(restored.shouldCollectStatistics(old.id)).toBe(false)
  expect(restored.shouldCollectStatistics(disabled.id)).toBe(false)
  expect(restored.shouldCollectStatistics(fresh.id)).toBe(true)
  const nextEpoch = new EventStore(root, () => "new-enablement")
  await nextEpoch.initialize()
  expect(nextEpoch.shouldCollectStatistics(fresh.id)).toBe(false)
  await restored.recordStatistics(disabled.id, observation)
  expect(restored.requireChat(disabled.id).statisticsState).toBeUndefined()
  await restored.setChatProvider(old.id, "codex")
  await restored.setSessionToken(old.id, "synthetic-thread")
  const fork = await restored.forkChat(old.id)
  expect(restored.shouldCollectStatistics(fork.id)).toBe(true)
  expect(restored.requireChat(fork.id).statisticsState?.snapshot.tokenUsage.outputTokens).toBe(0)
  enabled = false
  const untrackedFork = await restored.forkChat(old.id)
  expect(restored.requireChat(untrackedFork.id).statisticsState).toBeUndefined()
})

test("scheduled prompts restore archived chats and recover a crash before metadata checkpoint", async () => {
  const dir = await createTempDataDir()
  const store = new EventStore(dir)
  await store.initialize()
  const project = await store.openProject(join(dir, "project"))
  const chat = await store.createChat(project.id)
  await store.archiveChat(chat.id)
  const source = { kind: "schedule" as const, scheduleId: "schedule", name: "Daily check", runId: "run" }
  await store.appendMessage(chat.id, { _id: "scheduled", kind: "user_prompt", content: "Check", createdAt: Date.now() + 1, scheduleSource: source })
  expect(store.getChat(chat.id)?.archivedAt).toBeUndefined()
  await store.archiveChat(chat.id)
  // An ordinary message does not change the existing archive semantics.
  await store.appendMessage(chat.id, { _id: "ordinary", kind: "user_prompt", content: "Hello", createdAt: Date.now() + 2 })
  expect(store.getChat(chat.id)?.archivedAt).toBeTruthy()
  // Simulate process death after the transcript append but before the log and checkpoint.
  await appendFile(join(dir, "transcripts", `${chat.id}.jsonl`), JSON.stringify({ _id: "crash", kind: "user_prompt", content: "Recovered check", createdAt: Date.now() + 3, scheduleSource: source }) + "\n")
  const recovered = new EventStore(dir)
  await recovered.initialize()
  expect(recovered.getChat(chat.id)?.archivedAt).toBeUndefined()
  const again = new EventStore(dir)
  await again.initialize()
  expect(again.getChat(chat.id)?.archivedAt).toBeUndefined()
})

test("workspace introductions survive replay and compaction without overwriting concurrent edits", async () => {
  const root = await createTempDataDir()
  const store = new EventStore(root)
  await store.initialize()
  const { id } = await store.openProject(root, "Example")
  const text = "📄".repeat(300)
  await expect(store.setProjectDescription(id, text + "!", "")).rejects.toThrow("300")
  await Promise.all([
    store.setProjectDescription(id, text, ""),
    expect(store.setProjectDescription(id, "stale", "")).rejects.toThrow("changed elsewhere"),
  ])
  await store.setProjectDescription(id, text, "")
  await store.renameProjectSidebarTitle(id, "Research")
  const reopened = new EventStore(root)
  await reopened.initialize()
  expect(reopened.getProject(id)?.description).toBe(text)
  await reopened.compact()
  const restored = new EventStore(root)
  await restored.initialize()
  expect(restored.getProject(id)?.description).toBe(text)
  await restored.setProjectDescription(id, "", text)
  const cleared = new EventStore(root)
  await cleared.initialize()
  expect(cleared.getProject(id)?.description).toBeUndefined()
  expect(cleared.getProject(id)?.sidebarTitle).toBe("Research")
})

test("live tools and context snapshots become compact history without raw payloads", async () => {
  const dir = await createTempDataDir()
  const store = new EventStore(dir)
  await store.initialize()
  const project = await store.openProject("/tmp/project")
  const { id } = await store.createChat(project.id)
  await store.appendMessage(id, entry("user_prompt", 1, { content: "Make a report" }))
  const call = toolCall(2, "a")
  if (call.kind !== "tool_call") throw new Error("Expected tool")
  call.tool.rawInput = { command: "private-command" }
  await store.appendMessage(id, call)
  await store.appendMessage(id, toolCall(3, "b"))
  for (let i = 1; i <= 30; i++) {
    await store.appendMessage(id, { kind: "context_window_updated", _id: "usage-" + i, createdAt: i + 3,
      usage: { usedTokens: i, compactsAutomatically: true } })
  }
  const live = (await store.getRecentMessagesPage(id, 40)).messages
  expect(live.filter(row => row.kind === "tool_summary" && row.pending)).toHaveLength(2)
  expect(live.at(-1)).toMatchObject({ usage: { usedTokens: 30 } })
  expect(JSON.stringify(live)).not.toContain("private-command")
  await store.appendMessage(id, { _id: "failed", createdAt: 34, kind: "tool_result",
    toolId: "b", content: "private-output", isError: true })
  await store.appendMessage(id, toolResult(35, "a", "private-output".repeat(50000)))
  await store.appendMessage(id, { ...entry("assistant_text", 36, { text: "report.pdf" }), debugRaw: "private-envelope" })
  await store.appendMessage(id, { kind: "result", _id: "done", result: "Completed", createdAt: 37, durationMs: 10, subtype: "success", isError: false })
  await store.recordTurnFinished(id)
  const raw = await readFile(join(dir, "transcripts", id + ".jsonl"), "utf8")
  expect(raw).not.toContain("private-")
  expect(raw.length).toBeLessThan(2000)
  const reopened = new EventStore(dir)
  await reopened.initialize()
  const rows = await reopened.readAllMessages(id)
  expect(rows.map(row => row.kind)).toEqual(["user_prompt", "tool_summary", "tool_summary",
    "assistant_text", "context_window_updated", "result"])
  expect(rows[1]).toMatchObject({ toolId: "b", isError: true, summaryOnly: true })
  expect(rows[2]).toMatchObject({ toolId: "a", summaryOnly: true })
  expect(rows[3]).toMatchObject({ text: "report.pdf" })
  expect(rows[4]).toMatchObject({ usage: { usedTokens: 30 } })
})

test("decisions survive cancellation and an unfinished tool never appears successful", async () => {
  const dir = await createTempDataDir()
  const store = new EventStore(dir)
  await store.initialize()
  const { id } = await store.createChat((await store.openProject("/tmp/project")).id)
  await store.appendMessage(id, { kind: "tool_call", createdAt: 1, _id: "q", tool: {
    kind: "tool", toolKind: "exit_plan_mode", toolName: "ExitPlanMode", toolId: "plan", input: { plan: "Write report" }
  } })
  await store.appendMessage(id, toolCall(2, "ordinary"))
  await store.appendMessage(id, toolResult(3, "plan", { approved: true }))
  await store.appendMessage(id, { kind: "context_window_updated", _id: "snapshot", createdAt: 4,
    usage: { usedTokens: 5, compactsAutomatically: true } })
  await store.recordTurnCancelled(id)
  const reopened = new EventStore(dir)
  await reopened.initialize()
  const rows = await reopened.readAllMessages(id)
  expect(rows[0]).toMatchObject({ tool: { input: { plan: "Write report" } } })
  expect(rows[1]).toMatchObject({ content: { approved: true } })
  expect(rows[2]).toMatchObject({ incomplete: true })
  expect(rows[3]).toMatchObject({ usage: { usedTokens: 5 } })
})
