import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
declare const STILLON_DSH_STATISTICS_SOURCE: string

// DSH 0.2 ignores permissionMode on resume. Use its own preset service after
// restoration, and require confirmation before the host submits the prompt.
const legacyPlugin = `
export const name = "stillon-resume-permissions"
export const inject = ["permissionPresets"]
export function apply(ctx) {
  ctx.on("agent/created", ({ agent }) => {
    const session = agent.session
    if (session.id !== process.env.STILLON_DSH_RESUME_ID) return
    const mode = process.env.DSH_PERMISSION_MODE
    ctx.permissionPresets.set(session, mode)
    const permissionMode = ctx.permissionPresets.current(session)
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "stillon.permissions",
      params: { sessionId: session.id, permissionMode } }) + "\\n")
  })
}
`

export async function sessionPatch(statistics: boolean, legacyResume: boolean) {
  if (!statistics && !legacyResume) return
  const directory = await mkdtemp(path.join(tmpdir(), "stillon-dsh-session-"))
  try {
    const patch = path.join(directory, "session.json")
    const insert = []
    if (legacyResume) {
      const plugin = path.join(directory, "permissions.mjs")
      await writeFile(plugin, legacyPlugin, { mode: 0o600 })
      insert.push({ id: "stillon-resume-permissions", name: plugin })
    }
    if (statistics) {
      const plugin = path.join(directory, "statistics.mjs")
      let source: string
      if (typeof STILLON_DSH_STATISTICS_SOURCE !== "undefined") source = STILLON_DSH_STATISTICS_SOURCE
      else {
        const build = await Bun.build({ entrypoints: [path.join(import.meta.dir, "statistics-plugin.ts")], target: "node", format: "esm" })
        if (!build.success) throw new Error("Unable to prepare native Harness statistics bridge.")
        source = await build.outputs[0]!.text()
      }
      await writeFile(plugin, source, { mode: 0o600 })
      insert.push({ id: "stillon-native-session-stats", name: "@deepseek-ai/dsh-session-stats" },
        { id: "stillon-session-statistics", name: plugin })
    }
    await writeFile(patch, JSON.stringify([{ insert }]), { mode: 0o600 })
    return { directory, patch }
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error }
}
