import { spawn } from "node:child_process"
import { lstat, readdir, realpath, stat } from "node:fs/promises"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { ARTIFACT_EXTENSIONS, artifactKind } from "../shared/file-prominence"
import { fileRenderer } from "../shared/file-renderers"
import { DEFAULT_ARTIFACT_LIMIT, MAX_ARTIFACT_LIMIT, type ProjectArtifact, type ProjectArtifactsResponse } from "../shared/project-artifacts"
import { isHiddenEntryName, isHiddenTreePath } from "../shared/project-tree"
import type { EventStore } from "./event-store"
import { isWithinPreviewDirectory } from "./preview-browser"
import { hasCommand } from "./process-utils"
import { createIgnoreFilter, mapInBatches } from "./project-tree"

const scanLimits = { timeMs: 1500, directories: 5000, candidates: 5000 }
const pathspecs = ARTIFACT_EXTENSIONS.map(extension => `:(icase)*.${extension}`)
const pending = new Map<string, { controller: AbortController; result: Promise<ProjectArtifactsResponse>; readers: number }>()

// Read Git's NUL-delimited output without buffering an unbounded repository listing.
function gitPaths(directory: string, args: string[], signal: AbortSignal, max: number, include: (name: string) => boolean) {
  return new Promise<{ ok: boolean; paths: string[]; capped: boolean }>(resolve => {
    const paths: string[] = []
    if (signal.aborted) return resolve({ ok: false, paths, capped: false })
    const child = spawn("git", ["-c", "core.fsmonitor=false", "-C", directory, "ls-files", ...args], {
      stdio: ["ignore", "pipe", "ignore"], windowsHide: true, signal, killSignal: "SIGKILL",
    })
    const decoder = new StringDecoder("utf8")
    const seen = new Set<string>()
    let tail = ""
    let capped = false
    child.stdout.on("data", (chunk: Buffer) => {
      if (capped) return
      const parts = (tail + decoder.write(chunk)).split("\0")
      tail = parts.pop() ?? ""
      for (const name of parts) {
        if (!include(name) || seen.has(name)) continue
        if (paths.length >= max) {
          capped = true
          child.kill("SIGKILL")
          break
        }
        seen.add(name)
        paths.push(name)
      }
    })
    child.on("error", () => resolve({ ok: false, paths, capped }))
    child.on("close", code => resolve({ ok: code === 0 || capped, paths, capped }))
  })
}

export async function scanProjectArtifacts(localPath: string, cancellation: AbortSignal, limits = scanLimits): Promise<ProjectArtifactsResponse> {
  const deadline = AbortSignal.timeout(limits.timeMs)
  const signal = AbortSignal.any([deadline, cancellation])
  const items: ProjectArtifact[] = []
  const seen = new Set<string>()
  let partial = false
  let candidateCount = 0
  const work = async () => {
    const root = await realpath(localPath)
    const hasGit = hasCommand("git")
    const ignored = createIgnoreFilter(root, false)
    const queue = [{ relative: "", probeGit: hasGit }]
    const queued = new Set([""])
    function enqueue(relative: string, probeGit: boolean) {
      if (queued.has(relative)) return
      if (queued.size >= limits.directories) { partial = true; return }
      queued.add(relative)
      queue.push({ relative, probeGit })
    }

    const inspect = async (paths: string[]) => {
      const candidates: Array<{ relative: string; kind: ProjectArtifact["kind"] }> = []
      for (const relative of paths) {
        const kind = artifactKind(relative)
        if (!kind || isHiddenTreePath(relative) || seen.has(relative)) continue
        if (candidateCount >= limits.candidates) { partial = true; break }
        candidateCount++
        seen.add(relative)
        candidates.push({ relative, kind })
      }
      await mapInBatches(candidates, async ({ relative, kind }) => {
        if (signal.aborted) return
        const file = path.join(root, relative)
        if (!isWithinPreviewDirectory(root, file)) return
        try {
          const entry = await lstat(file)
          if (!entry.isFile() && !entry.isSymbolicLink()) return
          const target = await realpath(file)
          if (!isWithinPreviewDirectory(root, target) || isHiddenTreePath(path.relative(root, target).split(path.sep).join("/"))) return
          const info = await stat(target)
          if (signal.aborted || !info.isFile()) return
          const name = path.posix.basename(relative)
          items.push({ path: relative, name, kind, size: info.size, mtimeMs: info.mtimeMs, previewable: Boolean(fileRenderer(name)) })
        } catch { /* The file may have changed during the scan. */ }
      })
    }

    for (let index = 0; index < queue.length && !signal.aborted; index++) {
      const { relative, probeGit } = queue[index]!
      const directory = path.join(root, relative)
      try {
        if (!(await lstat(directory)).isDirectory()) continue
        const canonical = await realpath(directory)
        if (!isWithinPreviewDirectory(root, canonical) || isHiddenTreePath(path.relative(root, canonical).split(path.sep).join("/"))) continue
        const entries = relative && hasGit && !probeGit ? await readdir(canonical, { withFileTypes: true }) : undefined
        const nested = entries?.some(entry => entry.name === ".git" && (entry.isFile() || entry.isDirectory()))
        if (probeGit || nested) {
          const files = await gitPaths(canonical, ["-co", "--exclude-standard", "-z", "--", ...pathspecs], signal, Math.max(0, limits.candidates - candidateCount),
            name => !isHiddenTreePath(name) && Boolean(artifactKind(name)))
          if (signal.aborted) break
          if (files.ok) {
            partial ||= files.capped
            const prefix = relative ? `${relative}/` : ""
            await inspect(files.paths.map(name => prefix + name))
            // Without --directory Git emits embedded repositories individually, even
            // beneath an untracked parent, and applies all enclosing excludes.
            const untracked = await gitPaths(canonical, ["-o", "--exclude-standard", "-z"], signal, limits.directories,
              name => name.endsWith("/") && !isHiddenTreePath(name))
            partial ||= untracked.capped || !untracked.ok
            for (const name of untracked.paths) {
              if (name.endsWith("/") && !isHiddenTreePath(name)) enqueue(prefix + name.slice(0, -1), true)
            }
            continue
          }
        }
        const visible = (entries ?? await readdir(canonical, { withFileTypes: true })).filter(entry => !isHiddenEntryName(entry.name))
        const excluded = await ignored(relative, visible.map(entry => entry.isDirectory() ? `${entry.name}/` : entry.name))
        const candidates: string[] = []
        for (const entry of visible) {
          const name = relative ? `${relative}/${entry.name}` : entry.name
          if (entry.isDirectory()) {
            if (!excluded.has(`${entry.name}/`)) enqueue(name, false)
          } else if (!excluded.has(entry.name) && (entry.isFile() || entry.isSymbolicLink())) {
            candidates.push(name)
          }
        }
        await inspect(candidates)
      } catch { partial = true }
    }
  }

  let onAbort: () => void = () => {}
  try {
    await Promise.race([work().catch(() => { partial = true }), new Promise<void>(resolve => {
      onAbort = resolve
      if (signal.aborted) resolve()
      else signal.addEventListener("abort", onAbort, { once: true })
    })])
  } finally {
    signal.removeEventListener("abort", onAbort)
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
  return { items: items.slice(0, MAX_ARTIFACT_LIMIT), partial: partial || signal.aborted }
}

async function readArtifacts(key: string, root: string, signal: AbortSignal) {
  let scan = pending.get(key)
  if (!scan || scan.controller.signal.aborted) {
    const controller = new AbortController()
    scan = { controller, readers: 0, result: scanProjectArtifacts(root, controller.signal) }
    const current = scan
    pending.set(key, scan)
    void scan.result.finally(() => { if (pending.get(key) === current) pending.delete(key) })
  }
  scan.readers++
  const current = scan
  let onAbort: () => void = () => {}
  try {
    return await Promise.race([current.result, new Promise<ProjectArtifactsResponse>(resolve => {
      onAbort = () => resolve({ items: [], partial: true })
      if (signal.aborted) onAbort()
      else signal.addEventListener("abort", onAbort, { once: true })
    })])
  } finally {
    signal.removeEventListener("abort", onAbort)
    if (--current.readers === 0) current.controller.abort()
  }
}

export async function handleProjectArtifacts(req: Request, url: URL, store: EventStore) {
  const match = /^\/api\/projects\/([^/]+)\/artifacts$/.exec(url.pathname)
  if (!match) return
  const respond = (body: ProjectArtifactsResponse | { error: string }, status = 200, extra?: Record<string, string>) => {
    const options = { status, headers: {
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Type": "application/json", ...extra,
    } }
    return req.method === "HEAD" ? new Response(null, options) : Response.json(body, options)
  }
  if (req.method !== "GET" && req.method !== "HEAD") return respond({ error: "Method not allowed" }, 405, { Allow: "GET, HEAD" })
  let id: string
  try { id = decodeURIComponent(match[1]!) } catch { return respond({ error: "Invalid workspace ID" }, 400) }
  const project = store.getProject(id)
  if (!project || project.deletedAt) return respond({ error: "Workspace not found" }, 404)
  const raw = url.searchParams.get("limit")
  const limit = raw && /^\d+$/.test(raw) ? Math.max(1, Math.min(Number(raw), MAX_ARTIFACT_LIMIT)) : DEFAULT_ARTIFACT_LIMIT
  if (req.method === "HEAD") return respond({ items: [], partial: false })
  const result = await readArtifacts(JSON.stringify([id, project.localPath]), project.localPath, req.signal)
  return respond({ items: result.items.slice(0, limit), partial: result.partial })
}
