import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile, unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { needsWorkspaceEntry } from "./workspace-entry"

test("respect canonical and legacy entries without writing a new one", async () => {
  const root = await mkdtemp(join(tmpdir(),"stillon-entry-"))
  try {
    expect(await needsWorkspaceEntry(root)).toBe(true)
    for (const name of ["AGENTS.md","Agent.md","agent.md"]) {
      await writeFile(join(root,name),"Existing")
      expect(await needsWorkspaceEntry(root)).toBe(false)
      await unlink(join(root,name))
    }
  } finally { await rm(root,{recursive:true,force:true}) }
})
