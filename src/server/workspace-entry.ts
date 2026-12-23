import { lstat } from "node:fs/promises"
import { join } from "node:path"

export async function needsWorkspaceEntry(root: string) {
  for (const name of ["AGENTS.md", "Agent.md", "agent.md"]) {
    try {
      await lstat(join(root, name))
      return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false
    }
  }
  return true
}
