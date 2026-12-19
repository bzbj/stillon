import { constants } from "node:fs"
import { lstat, open } from "node:fs/promises"
import path from "node:path"
import { workspaceDescription, WORKSPACE_DESCRIPTION_LIMIT } from "../shared/workspace-description"
import type { ProjectRecord } from "./events"

export function catalogEntry(project: ProjectRecord) {
  return {
    id: project.id,
    title: project.sidebarTitle || project.title,
    ...(project.description ? { description: project.description } : {}),
  }
}

// Explicit owner preview only. Never scan project folders during discovery.
export async function readWorkspaceDraft(directory: string) {
  const file = path.join(directory, "WORKSPACE.md")
  const info = await lstat(file).catch(() => null)
  if (!info?.isFile()) throw new Error("No regular WORKSPACE.md file found in this workspace.")
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = await handle.stat()
    if (!current.isFile() || current.ino !== info.ino || current.dev !== info.dev) throw new Error("File changed. Try again.")
    const buffer = Buffer.alloc(WORKSPACE_DESCRIPTION_LIMIT * 4 + 16)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead === buffer.length) throw new Error("WORKSPACE.md is too large. Use a short introduction.")
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead))
    return workspaceDescription(text.replace(/\r\n/g, "\n").trim())
  } finally {
    await handle.close()
  }
}
