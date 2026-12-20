import { test, expect } from "bun:test"
import { catalogEntry } from "./workspace-description"
import type { ProjectRecord } from "./events"
import { matchesTarget, targetKey } from "../shared/workspace-target"

test("discovery uses only the display name and optional published purpose", () => {
  const p = { id: "one", title: "Folder", sidebarTitle: "Research", localPath: "/private" } as ProjectRecord
  expect(catalogEntry(p)).toEqual({ id: "one", title: "Research" })
  expect(catalogEntry({ ...p, description: "Reports" }).description).toBe("Reports")
})

test("search across 55 destinations distinguishes matching names by computer", () => {
  const rows = Array.from({ length: 55 }, (_, i) => ({
    hostId: String(Math.floor(i / 10)),
    machine: "Mac" + Math.floor(i / 10),
    workspaceId: String(i),
    name: i % 10 === 4 ? "Research" : "Other",
    shared: i >= 50,
    description: "Reports",
  }))
  expect(new Set(rows.map(targetKey)).size).toBe(55)
  expect(rows.filter((t) => matchesTarget(t, "research"))).toHaveLength(6)
  expect(rows.filter((t) => matchesTarget(t, "mac5 RESEARCH rep"))).toEqual([rows[54]!])
})
