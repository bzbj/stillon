import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { WorkspaceEvents } from "./workspace-events"
import { historyPage, historyQuery } from "./task-history"

test("history survives restart, groups before pagination and scopes both rows and cursors", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "task-history-"))
  let events = new WorkspaceEvents(dir)
  try {
    function accept(chat: string, caller = "a", workspace = "w") {
      const id = crypto.randomUUID()
      events.reserveTask(caller, id, crypto.randomUUID(), workspace, "private")
      events.acceptTask(id, chat, crypto.randomUUID())
      return id
    }
    accept("one")
    const second = accept("two")
    const foreign = accept("other", "b")
    const wrongWorkspace = accept("elsewhere", "a", "another")
    const latest = accept("one")
    events.reserveTask("a", crypto.randomUUID(), crypto.randomUUID(), "w", "pending")
    events.close()
    events = new WorkspaceEvents(dir)
    const page = (before?: string) => historyPage(events.history("a", {workspaceId:"w",limit:1,before}),1)
    expect(page().nextCursor).toBe(latest)
    expect(page().rows[0]).toMatchObject({id:latest, turns:2})
    expect(page(latest).rows[0]?.id).toBe(second)
    expect(page(latest).nextCursor).toBeNull()
    for (const cursor of [foreign, wrongWorkspace, second]) expect(page(cursor).rows).toEqual([])
  } finally {
    events.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("history rejects ambiguous targets, invalid cursors and oversized pages", () => {
  for (const invalid of ["", "workspaceId=a&workspaceId=b", "workspaceId=a&limit=11",
    "workspaceId=a&before=1", "workspaceId=a&caller=other"]) {
    expect(historyQuery(new URLSearchParams(invalid))).toBeNull()
  }
  expect(historyQuery(new URLSearchParams("workspaceId=a"))).toEqual({workspaceId:"a",limit:5})
})

test("saved file confirmation survives restart and never applies to legacy tasks", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "task-receipts-"))
  let events = new WorkspaceEvents(dir)
  try {
    events.db.query("INSERT INTO local_task VALUES(?,?,?,?,?,?,?)")
      .run("earlier","owner","old","w","old-fingerprint","thread","run")
    events.reserveTask("owner","current","new","w","new-fingerprint")
    events.acceptTask("current","thread","run2",true)
    events.close()
    events = new WorkspaceEvents(dir)
    expect(events.filesVerified("earlier")).toBe(false)
    const retry=events.reserveTask("owner","other","new","w","new-fingerprint")
    expect(retry.id).toBe("current")
    expect(events.filesVerified(retry.id)).toBe(true)
  } finally {
    events.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
