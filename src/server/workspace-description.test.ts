import { test, expect } from "bun:test"
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { readWorkspaceDraft } from "./workspace-description"

test("draft preview reads bounded text and rejects linked files", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "introduction-"))
  const file = path.join(root, "WORKSPACE.md")
  try {
    await expect(readWorkspaceDraft(root)).rejects.toThrow("WORKSPACE.md")
    await writeFile(file, "Research\r\nReports\n")
    expect(await readWorkspaceDraft(root)).toBe("Research\nReports")
    await writeFile(file, "x".repeat(4096))
    await expect(readWorkspaceDraft(root)).rejects.toThrow("too large")
    if (process.platform !== "win32") {
      await rm(file)
      await symlink(import.meta.path, file)
      await expect(readWorkspaceDraft(root)).rejects.toThrow("regular")
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
