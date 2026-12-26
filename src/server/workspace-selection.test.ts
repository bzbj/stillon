import { expect, test } from "bun:test"
import { randomBytes } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { matchesTarget, type WorkspaceTarget } from "../shared/workspace-target"
import { deriveSidebarData } from "./read-models"
import { startStillOnServer } from "./server"
import { WorkspaceEvents } from "./workspace-events"
import { WorkspaceSelection } from "./workspace-selection"

test("local and connected pickers follow the target sidebar on every catalog read", async () => {
  const root = await mkdtemp(join(tmpdir(), "stillon-picker-"))
  const app = await startStillOnServer({
    dataDir: join(root, "data"), discoveryHome: root, port: 0,
    codexModelDiscovery: { discover: async () => { throw new Error("offline") } },
    connect: { origin: "http://127.0.0.1:1" },
  })
  const events = new WorkspaceEvents(root)
  try {
    const { store } = app
    const origin = "http://127.0.0.1:" + app.port
    const token = randomBytes(32).toString("base64url")
    await writeFile(join(store.dataDir, "agent-token"), token, { mode: 0o600 })
    const hostId = "a".repeat(32)
    const picker = new WorkspaceSelection(store, events, async () => {
      const response = await fetch(origin + "/api/workspace-catalog", { headers: { Origin: origin } })
      expect(response.headers.get("cache-control")).toBe("no-store")
      const entries: { id: string; title: string }[] = await response.json()
      return Response.json({
        textDelivery: 1, sharedWorkspaces: [],
        computers: [{
          hostId, hostName: "Other computer", online: true, status: "available",
          workspaces: entries.map(w => ({ workspaceId: w.id, workspaceName: w.title })),
        }],
      })
    })
    const add = async (name: string, time: number) => {
      const project = await store.openProject(join(root, name), name)
      project.updatedAt = time
      return project.id
    }
    const a = await add("Team A", 10)
    const b = await add("Personal", 30)
    const c = await add("Team Z", 20)
    const recentKey = hostId + ":" + b
    events.db.run(
      "INSERT INTO delegation_turn(parent,destination,request,mode,task,label) VALUES(?,?,?,?,?,?)",
      ["parent", recentKey, "request", "new", "task", "Personal"],
    )
    const ids = (targets: WorkspaceTarget[]) => targets.map(t => t.workspaceId)
    async function check(expected: string[]) {
      const sidebar = deriveSidebarData(store.state, new Map(), { sidebarProjectOrder: store.getSidebarProjectOrder() })
      expect(sidebar.projectGroups.map(g => g.groupKey)).toEqual(expected)
      const agent = await fetch(origin + "/api/agent/v1/workspaces", { headers: { Authorization: "Bearer " + token } })
      expect((await agent.json()).map((w: { id: string }) => w.id)).toEqual(expected)
      const local = await fetch(origin + "/api/workspace-targets", { headers: { Origin: origin } })
      expect(ids((await local.json()).targets)).toEqual(expected)
      const remote = await picker.targets(true, () => true)
      expect(remote.recent).toEqual([recentKey])
      expect(ids(remote.targets)).toEqual(expected)
      expect(ids(remote.targets.filter(t => matchesTarget(t, "team")))).toEqual(expected.filter(id => id === a || id === c))
    }
    await check([b, c, a])
    await store.setSidebarProjectOrder([c, b, a])
    await check([c, b, a])
    await store.setSidebarProjectOrder([a, c])
    const d = await add("New", 40)
    const e = await add("Another", 40)
    await check([a, c, d, e, b])
    await store.removeProject(a)
    await check([c, d, e, b])
  } finally {
    events.close()
    await app.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test("a future capability disables only that operation and never relaxes target identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "picker-version-"))
  const events = new WorkspaceEvents(root)
  try {
    const machine = {
      hostId: "a".repeat(32), hostName: "Office", status: "available", online: true,
      workspaces: [
        { workspaceId: "B", workspaceName: "Finance", taskUploads: 2, futureAction: 1 },
        { workspaceId: "C", workspaceName: "Legal", taskUploads: 1 },
      ],
    }
    const catalog = { computers: [machine], textDelivery: 1, sharedWorkspaces: [] }
    const picker = new WorkspaceSelection(null!, events, async () => Response.json(catalog))
    const read = async () => (await picker.targets(true, () => true)).targets
    expect((await read()).map(t => [t.name,t.taskUploads,t.unavailable])).toEqual([
      ["Finance", false, false], ["Legal", true, false],
    ])
    catalog.textDelivery = 2
    expect((await read()).every(t => t.unavailable)).toBe(true)
    machine.hostId = "invalid"
    await expect(read()).rejects.toThrow()
  } finally {
    events.close()
    await rm(root, {recursive:true,force:true})
  }
})

test("activity is local, scoped, bounded and merged into an accepted task", async () => {
  const root = await mkdtemp(join(tmpdir(), "activity-"))
  let events = new WorkspaceEvents(root)
  try {
    for (let n=0; n<105; n++) events.recordActivity("a","Legal","Viewed items " + n)
    events.recordActivity("a","Finance","Task delivery unconfirmed","request")
    events.recordActivity("b","Other","Compared quotes")
    events.close()
    events = new WorkspaceEvents(root)
    expect(events.activity("a")).toHaveLength(100)
    expect(events.activity("b").map(a=>a.summary)).toEqual(["Compared quotes"])
    events.planDelegation("a",":finance","request","new","Finance")
    events.recordDelegation("a","request","task",null)
    expect(events.activity("a").some(a=>a.id==="request")).toBe(false)
  } finally {
    events.close()
    await rm(root, {recursive:true,force:true})
  }
})
