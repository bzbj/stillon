import { spawn } from "node:child_process"
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises"
import path from "node:path"
import ignore from "ignore"
import { fileRenderer } from "../shared/file-renderers"
import { isHiddenEntryName, isHiddenTreePath, PROJECT_TREE_MAX_ENTRIES, type ProjectTreeEntry, type ProjectTreeResponse } from "../shared/project-tree"
import type { EventStore } from "./event-store"
import { isWithinPreviewDirectory } from "./preview-browser"
import { hasCommand } from "./process-utils"

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
const statConcurrency = 32

export async function mapInBatches<T, R>(items: T[], map: (item: T) => Promise<R>) {
  const results: R[] = []
  for (let index = 0; index < items.length; index += statConcurrency) {
    results.push(...await Promise.all(items.slice(index, index + statConcurrency).map(map)))
  }
  return results
}

export function gitIgnored(directory: string, names: string[]): Promise<Set<string> | undefined> {
  if (!names.length) return Promise.resolve(new Set())
  return new Promise(resolve => {
    const child = spawn("git", ["-c", "core.fsmonitor=false", "-C", directory, "check-ignore", "-z", "--stdin"], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      timeout: 3000,
      killSignal: "SIGKILL",
    })
    const chunks: Buffer[] = []
    child.stdout.on("data", chunk => chunks.push(chunk))
    child.stdin.on("error", () => {})
    child.on("error", () => resolve(undefined))
    child.on("close", code => {
      if (code === 1) resolve(new Set())
      else if (code === 0) resolve(new Set(Buffer.concat(chunks).toString("utf8").split("\0").filter(Boolean).map(name => name.slice(2))))
      else resolve(undefined)
    })
    child.stdin.end(names.map(name => `./${name}\0`).join(""))
  })
}

export function createIgnoreFilter(root: string, gitAvailable = hasCommand("git")) {
  const rules = new Map<string, Promise<ReturnType<typeof ignore>>>()
  const rulesAt = (directory: string) => {
    let matcher = rules.get(directory)
    if (!matcher) {
      const file = path.join(root, directory, ".gitignore")
      matcher = (async () => {
        try {
          if (!(await lstat(file)).isFile()) return ignore()
          return ignore().add(await readFile(file, "utf8"))
        } catch {
          return ignore()
        }
      })()
      rules.set(directory, matcher)
    }
    return matcher
  }
  return async (directory: string, names: string[]) => {
    if (gitAvailable) {
      const ignored = await gitIgnored(path.join(root, directory), names)
      if (ignored) return ignored
    }
    const segments = directory ? directory.split("/") : []
    const matchers = await Promise.all(Array.from({ length: segments.length + 1 }, (_, index) =>
      rulesAt(segments.slice(0, index).join("/"))))
    return new Set(names.filter(name => {
      let ignored = false
      for (const [index, matcher] of matchers.entries()) {
        const result = matcher.test([...segments.slice(index), name].join("/"))
        if (result.ignored || result.unignored) ignored = result.ignored
      }
      return ignored
    }))
  }
}

// Normalize only current-directory segments. Never resolve .., drive or UNC
// paths, or strip the leading dot from a hidden name.
export function treeDirectoryPath(value: string) {
  const rawPath = value.replaceAll("\\", "/")
  if (rawPath.includes("\0") || rawPath.startsWith("/") || rawPath.split("/").some(segment => segment === ".." || /^[a-z]:/i.test(segment))) {
    return undefined
  }
  return rawPath.split("/").filter(segment => segment && segment !== ".").join("/")
}

export async function handleProjectTree(req: Request, url: URL, store: EventStore, page?: {offset:number;query?:string}) {
  const match = /^\/api\/projects\/([^/]+)\/tree$/.exec(url.pathname)
  if (!match) return
  const respond = (body: ProjectTreeResponse | { error: string }, status = 200, extra?: Record<string, string>) => {
    const options = { status, headers: { ...headers, ...extra, "Content-Type": "application/json" } }
    return req.method === "HEAD" ? new Response(null, options) : Response.json(body, options)
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return respond({ error: "Method not allowed" }, 405, { Allow: "GET, HEAD" })
  }

  let projectId: string
  try {
    projectId = decodeURIComponent(match[1]!)
  } catch {
    return respond({ error: "Invalid workspace ID" }, 400)
  }
  const project = store.getProject(projectId)
  if (!project || project.deletedAt) return respond({ error: "Workspace not found" }, 404)

  const relativePath = treeDirectoryPath(url.searchParams.get("path") ?? "")
  if (relativePath === undefined) return respond({ error: "Invalid directory path" }, 400)
  const notFound = () => respond({ error: "Directory not found" }, 404)
  if (isHiddenTreePath(relativePath)) return notFound()

  try {
    const root = await realpath(project.localPath)
    const directory = await realpath(path.join(root, relativePath))
    if (!isWithinPreviewDirectory(root, directory) || !(await stat(directory)).isDirectory()) return notFound()
    const canonicalPath = path.relative(root, directory).split(path.sep).join("/")
    if (isHiddenTreePath(canonicalPath)) return notFound()

    const ignored = createIgnoreFilter(root)
    // Check ancestors in their parent repositories, including a nested repository's root.
    for (const candidate of new Set([relativePath, canonicalPath])) {
      let parent = ""
      for (const segment of candidate.split("/").filter(Boolean)) {
        const entry = path.join(root, parent, segment)
        // Git indexes a symlink as a file even when it points to a directory.
        const name = (await lstat(entry)).isSymbolicLink() ? segment : `${segment}/`
        if ((await ignored(parent, [name])).has(name)) return notFound()
        parent = path.relative(root, await realpath(entry)).split(path.sep).join("/")
        if (parent === ".." || parent.startsWith("../") || path.isAbsolute(parent) || isHiddenTreePath(parent)) return notFound()
      }
    }

    const dirents = await readdir(directory, { withFileTypes: true })
    const visible = await mapInBatches(dirents.filter(entry => !isHiddenEntryName(entry.name)), async entry => {
      if (entry.isDirectory()) return { name: entry.name, kind: "directory" } as const
      if (entry.isFile()) return { name: entry.name, kind: "file" } as const
      if (!entry.isSymbolicLink()) return null
      try {
        const target = await realpath(path.join(directory, entry.name))
        if (!isWithinPreviewDirectory(root, target) || isHiddenTreePath(path.relative(root, target).split(path.sep).join("/"))) return null
        const info = await stat(target)
        if (info.isDirectory()) return { name: entry.name, kind: "directory", symlink: true } as const
        if (info.isFile()) return { name: entry.name, kind: "file", symlink: true } as const
      } catch {
        // A symlink may be dangling or become inaccessible while listing.
      }
      return null
    })
    const candidates = visible.filter(entry => entry !== null)
    const ignoreName = (entry: typeof candidates[number]) => entry.kind === "directory" && !entry.symlink ? `${entry.name}/` : entry.name
    const ignoredNames = await ignored(canonicalPath, candidates.map(ignoreName))
    const query = page?.query?.toLowerCase()
    const sorted = candidates.filter(entry => !ignoredNames.has(ignoreName(entry)) && (!query || entry.name.toLowerCase().includes(query)))
    sorted.sort((a, b) => a.kind === b.kind
      ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
      : a.kind === "directory" ? -1 : 1)

    const start = page?.offset ?? 0
    const end = start + (page ? 30 : PROJECT_TREE_MAX_ENTRIES)
    const entries = await mapInBatches(sorted.slice(start, end), async (entry): Promise<ProjectTreeEntry | null> => {
      try {
        const file = await realpath(path.join(directory, entry.name))
        if (!isWithinPreviewDirectory(root, file) || isHiddenTreePath(path.relative(root, file).split(path.sep).join("/"))) return null
        const info = await stat(file)
        if (entry.kind === "directory" ? !info.isDirectory() : !info.isFile()) return null
        return { name: entry.name, kind: entry.kind, size: info.size, mtimeMs: info.mtimeMs, previewable: entry.kind === "file" && Boolean(fileRenderer(entry.name)) }
      } catch {
        return null
      }
    })
    return respond({ path: relativePath, entries: entries.filter(entry => entry !== null), truncated: sorted.length > end,
      ...(page ? {nextOffset:sorted.length > end ? end : null} : {}) })
  } catch {
    return notFound()
  }
}
