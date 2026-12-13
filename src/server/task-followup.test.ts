import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TaskFollowups } from "./task-followup"
import { WorkspaceEvents } from "./workspace-events"
import type { AgentCoordinator } from "./agent"
import type { EventStore } from "./event-store"

test("receipt survives restart, late notices are harmless, revoked review is never run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "follow-"))
  const parent = "parent"
  const task = crypto.randomUUID()
  const source = { projectId: "source", provider: "codex" }
  const store = { getChat: () => source, requireChat: () => source, getProject: () => true } as unknown as EventStore
  let reviews = 0,
    reads = 0,
    busy = true
  const agent = {
    canContinueDelegation: () => !busy,
    reviewDelivery: () => {
      reviews++
    },
  } as unknown as AgentCoordinator
  let events = new WorkspaceEvents(dir)
  const open = () =>
    new TaskFollowups(
      events,
      store,
      agent,
      async () => {
        reads++
        if (!busy) return new Response(null, { status: 403 })
        return Response.json({ chat: "child", state: "completed", text: "review", questions: [] })
      },
      () => true,
    )
  let follow = open()
  const sent = { changes: [], received: [] }
  const notify = (revision: number) =>
    follow.receive("a", sent, {
      watch: [],
      recorded: [],
      notices: [{ task, revision, state: "completed", pending: false }],
    })
  try {
    events.planDelegation(parent, "b:w", "req", "new", "target")
    follow.plan(parent, "req", "resume", "origin")
    events.recordDelegation(parent, "req", "b:w:" + task, "/chat/child")
    events.db.exec(
      "INSERT INTO event(workspace,chat,message,type,time,runId) VALUES('source','parent','done','run.completed',1,'origin')",
    )
    notify(8)
    await follow.stop()
    events.db.close()
    expect(() => follow.idle(parent)).not.toThrow()
    events = new WorkspaceEvents(dir)
    follow = open()
    expect(follow.beat("a").received).toEqual([{ task, revision: 8 }])
    follow.schedule()
    for (let i = 0; i < 100 && follow.cards(parent)[0]?.delivery !== "ready"; i++) await Bun.sleep(10)
    expect(follow.cards(parent)[0]?.delivery).toBe("ready")
    notify(7)
    notify(8)
    await Bun.sleep(80)
    expect(reads).toBe(1)
    busy = false
    follow.idle(parent)
    for (let i = 0; i < 100 && follow.cards(parent)[0]?.delivery !== "check"; i++) await Bun.sleep(10)
    expect(follow.cards(parent)[0]?.delivery).toBe("check")
    expect(reads).toBe(2)
    expect(reviews).toBe(0)
  } finally {
    await follow.stop()
    events.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
