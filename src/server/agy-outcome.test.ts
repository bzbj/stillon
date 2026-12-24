import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdirSync, mkdtempSync, rmSync, linkSync, renameSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { AgyWatchdog, watchAgy } from "../../addons/acp/src/agy-outcome"

test("AGY attributes only new steps and requires an intact matching text response without tool calls", () => {
  const root = mkdtempSync(path.join(tmpdir(), "agy-test-"))
  const dir = path.join(root, "antigravity-acp", "conversations")
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, "test.db")
  const db = new Database(file)
  try {
    db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, step_payload BLOB)")
    const add = (kind: number, data: number[] = [], status = 3, format = 0) =>
      db.query("INSERT INTO steps(step_type,status,step_format,step_payload) VALUES (?,?,?,?)").run(kind, status, format, Buffer.from(data))
    add(14)
    add(17)
    const inspect = watchAgy("test", root)!
    expect(inspect("ok")).toBeUndefined()
    add(14)
    const final = [162, 1, 4, 10, 2, 111, 107]
    add(15, final, 2)
    expect(inspect("ok")).toBeUndefined()
    add(15, final, 3, 1)
    expect(inspect("ok")).toBeUndefined()
    add(15, [162, 1, 6, 10, 2, 111, 107, 58, 0])
    expect(inspect("ok")).toBeUndefined()
    add(15, [...final, 128])
    expect(inspect("ok")).toBeUndefined()
    add(15, final)
    expect(inspect("other")).toBeUndefined()
    expect(inspect("ok")).toBe("final")
    add(127)
    add(15, final)
    expect(inspect("ok")).toBeUndefined()
    add(17)
    expect(inspect("")).toBe("error")
    add(14)
    add(17)
    expect(inspect("")).toBeUndefined()
    expect(watchAgy("../test", root)).toBeUndefined()
    linkSync(file, path.join(dir, "copy.db"))
    expect(watchAgy("test", root)).toBeUndefined()
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test("AGY cancels verification on progress, pending tools and permission review", async () => {
  let checks = 0, pending = false
  const watch = new AgyWatchdog(() => { checks++; return "final" }, () => pending, 5, 1000)
  try {
    watch.activity()
    watch.activity(true)
    watch.activity()
    await Bun.sleep(15)
    watch.activity(true)
    watch.tool("shell", "pending")
    watch.activity(true)
    await Bun.sleep(15)
    watch.tool("shell", "completed")
    watch.activity(true)
    pending = true
    await Bun.sleep(15)
    expect(checks).toBe(0)
    pending = false
    watch.activity()
    watch.activity(true)
    expect(await watch.result).toBeUndefined()
    expect(checks).toBe(1)
  } finally { watch.clear() }
})

test("AGY accounting alone cannot extend a silent prompt or prove success", async () => {
  const watch = new AgyWatchdog(() => undefined, () => false, 5, 25)
  try {
    watch.activity()
    watch.activity(true)
    expect(await watch.result).toContain("unconfirmed")
  } finally { watch.clear() }
})

test("AGY can observe a newly created store and ignores replacement files", () => {
  const root = mkdtempSync(path.join(tmpdir(), "agy-new-"))
  try {
    const inspect = watchAgy("new", root)!
    expect(inspect("")).toBeUndefined()
    const dir = path.join(root, "antigravity-acp", "conversations")
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, "new.db")
    const create = () => {
      const db = new Database(file)
      db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type, status, step_format, step_payload); INSERT INTO steps(step_type) VALUES(14),(17)")
      db.close()
    }
    create()
    expect(inspect("")).toBe("error")
    renameSync(file, file + ".old")
    create()
    expect(inspect("")).toBeUndefined()
  } finally { rmSync(root, { recursive: true, force: true }) }
})
