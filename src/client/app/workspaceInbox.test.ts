import { expect, test } from "bun:test"
import type { TaskCard } from "../../shared/task-followup"
import { inboxDelay, type WorkspaceInbox } from "./workspaceInbox"

const empty: WorkspaceInbox = { changeEvents: 1, cards: [], proposal: null, links: [] }
function task(delivery: string): TaskCard {
  return { taskId: "task", chat: "destination", label: "Finance", state: "running", text: "", questions: [],
    delivery, mode: "notify", canCancel: false }
}

test("an active chat and a workspace permission alone do not need rapid reads", () => {
  const permission = { name: "Finance", machine: "Office", requestId: "grant", authorizedUntil: Date.now() + 5000 }
  for (const running of [true, false]) {
    expect(inboxDelay(empty, running, true)).toBe(30000)
    expect(inboxDelay({ ...empty, connection: permission }, running, true)).toBe(30000)
    const cards = ["received", "offline", "started", "ready", "check", "manual"].map(task)
    expect(inboxDelay({ ...empty, cards }, running, true)).toBe(30000)
  }
})

test("a single confirmation or live task keeps the quick interval for the entire inbox", () => {
  const proposal = { id: "request", label: "Finance", scope: "text", text: "Check tax" }
  expect(inboxDelay({ ...empty, proposal }, false, true)).toBe(1800)
  for (const n of [1, 10]) {
    const cards = [task("received"), ...Array.from({ length: n }, () => task("waiting"))]
    expect(inboxDelay({ ...empty, cards }, false, true)).toBe(1800)
  }
})

test("older hosts and a dropped socket keep the running-chat fallback", () => {
  const old = { ...empty, changeEvents: undefined }
  expect(inboxDelay(old, true, true)).toBe(1800)
  expect(inboxDelay(old, false, true)).toBe(30000)
  expect(inboxDelay(empty, true, false)).toBe(1800)
  expect(inboxDelay(empty, false, false)).toBe(30000)
})
