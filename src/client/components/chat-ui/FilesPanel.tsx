import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react"
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderTree, Layers, RefreshCw, X } from "lucide-react"
import { DEFAULT_ARTIFACT_LIMIT, type OutputSource, type ProjectArtifactsResponse } from "../../../shared/project-artifacts"
import { PROJECT_TREE_MAX_ENTRIES, type ProjectTreeEntry, type ProjectTreeResponse } from "../../../shared/project-tree"
import { copyTextToClipboard } from "../../lib/clipboard"
import { useLinkCapabilities } from "../../lib/linkCapabilities"
import { getResourceEpoch, subscribeResourceScope } from "../../lib/resourceRequests"
import { useRightSidebarStore } from "../../stores/rightSidebarStore"
import { getTreeFileAppearance } from "../file-prominence-icons"
import { OpenExternalContextMenuContent, type FileAction } from "../open-external-menu"
import { Button } from "../ui/button"
import { FilesOutputs, openFileContextMenu } from "./FilesOutputs"
import { ContextMenu, ContextMenuTrigger } from "../ui/context-menu"

type Props = {
  onGoToMessage?: (source: OutputSource) => void
  allowRemoval?: boolean
  outputsOnly?: boolean
  onShowFiles?: () => void
  projectId: string
  projectTitle: string
  running: boolean
  conversationId?: string
  onClose: () => void
  onOpenFile: (path: string, previewable: boolean, action?: FileAction) => Promise<void>
}

type DirectoryState = { data?: ProjectTreeResponse; error?: string }
type TreeRow = {
  path: string
  parent: string
  level: number
  position: number
  siblingCount: number
  entry: ProjectTreeEntry
}
type TreeItem = { row: TreeRow } | { directory: string; level: number }
const noExpanded: string[] = []

export function FilesPanel(props: Props) {
  const epoch = useSyncExternalStore(subscribeResourceScope, getResourceEpoch, getResourceEpoch)
  return <ProjectFilesPanel key={JSON.stringify([props.projectId, props.conversationId, epoch])} {...props} />
}

function ProjectFilesPanel({ onGoToMessage, allowRemoval, outputsOnly, onShowFiles, projectId, projectTitle, running, conversationId, onClose, onOpenFile }: Props) {
  const expanded = useRightSidebarStore(state => state.projectFiles[projectId]?.expanded ?? noExpanded)
  const setExpanded = useRightSidebarStore(state => state.setFileExpanded)
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>(() => Object.create(null))
  const [focusedPath, setFocusedPath] = useState<string>()
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [completedRefresh, setCompletedRefresh] = useState(0)
  const [workspace, setWorkspace] = useState(!conversationId)
  const [pages, setPages] = useState<number[]>([])
  const offset = pages.at(-1) ?? 0
  const [outputs, setOutputs] = useState<ProjectArtifactsResponse>()
  const [scanFailed, setScanFailed] = useState(false)
  const [outputsLoading, setOutputsLoading] = useState(true)
  const refreshing = refreshVersion !== completedRefresh
  const [revealPath, setRevealPath] = useState<string>()
  const [selectedPath, setSelectedPath] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const requests = useRef(new Map<string, AbortController>())
  const loaded = useRef(new Set<string>())
  const rowElements = useRef(new Map<string, HTMLButtonElement>())
  const previousRun = useRef({ running, conversationId })
  const capabilities = useLinkCapabilities()

  const load = useCallback(async (directory: string, refresh = false) => {
    if (!refresh && (loaded.current.has(directory) || requests.current.has(directory))) return
    requests.current.get(directory)?.abort()
    const controller = new AbortController()
    requests.current.set(directory, controller)
    setDirectories(current => ({ ...current, [directory]: { data: Object.hasOwn(current, directory) ? current[directory]?.data : undefined } }))

    const query = new URLSearchParams({ path: directory })
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/tree?${query}`, {
        cache: "no-store", signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (response.status === 404 && directory) {
        for (const path of useRightSidebarStore.getState().projectFiles[projectId]?.expanded ?? []) {
          if (path === directory || path.startsWith(`${directory}/`)) {
            if (path !== directory) requests.current.get(path)?.abort()
            loaded.current.delete(path)
            setExpanded(projectId, path, false)
          }
        }
        setDirectories(current => Object.fromEntries(Object.entries(current).filter(
          ([path]) => path !== directory && !path.startsWith(`${directory}/`)
        )))
        return
      }
      if (!response.ok) throw new Error("Couldn’t load this folder.")
      const data = await response.json() as ProjectTreeResponse
      if (controller.signal.aborted) return
      loaded.current.add(directory)
      setDirectories(current => ({ ...current, [directory]: { data } }))
    } catch {
      if (controller.signal.aborted) return
      loaded.current.add(directory)
      setDirectories(current => ({ ...current, [directory]: { error: "Couldn’t load this folder." } }))
    } finally {
      if (requests.current.get(directory) === controller) requests.current.delete(directory)
    }
  }, [projectId, setExpanded])

  const refresh = useCallback(() => {
    setRefreshVersion(value => value + 1)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const scan = async () => {
      setOutputsLoading(true)
      const query = new URLSearchParams({ limit: String(DEFAULT_ARTIFACT_LIMIT), offset: String(offset) })
      if (!workspace && conversationId) query.set("chatId", conversationId)
      try {
        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/artifacts?${query}`, {
          cache: "no-store", signal: controller.signal,
        })
        if (!response.ok) throw new Error()
        const result = await response.json() as ProjectArtifactsResponse
        if (!controller.signal.aborted) { setOutputs(result); setScanFailed(false) }
      } catch {
        if (!controller.signal.aborted) setScanFailed(true)
      } finally {
        if (!controller.signal.aborted) setOutputsLoading(false)
      }
    }

    const scanning = outputsOnly ? scan() : Promise.resolve()
    if (refreshVersion > 0) {
      const paths = useRightSidebarStore.getState().projectFiles[projectId]?.expanded ?? noExpanded
      const loadingDirectories = outputsOnly ? Promise.resolve() : Promise.all(["", ...paths].map(directory => load(directory, true)))
      const minimumDuration = new Promise<void>(resolve => {
        timer = setTimeout(resolve, 500)
      })
      void Promise.all([scanning, loadingDirectories, minimumDuration]).then(() => {
        if (!controller.signal.aborted) setCompletedRefresh(refreshVersion)
      })
    }

    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [load, outputsOnly, projectId, refreshVersion, conversationId, workspace, offset])

  useEffect(() => {
    const pending = requests.current
    return () => {
      for (const request of pending.values()) request.abort()
      pending.clear()
    }
  }, [])

  useEffect(() => {
    if (!outputsOnly) for (const directory of ["", ...expanded]) load(directory)
  }, [expanded, load, outputsOnly])

  useEffect(() => {
    const previous = previousRun.current
    previousRun.current = { running, conversationId }
    if (previous.running && !running && previous.conversationId === conversationId) refresh()
  }, [conversationId, refresh, running])

  const openPaths = new Set(expanded)
  const rows: TreeRow[] = []
  const items: TreeItem[] = []
  function collect(directory: string, level: number) {
    const state = Object.hasOwn(directories, directory) ? directories[directory] : undefined
    const data = state?.data
    if (data) {
      for (const [index, entry] of data.entries.entries()) {
        const path = directory ? `${directory}/${entry.name}` : entry.name
        const row = { path, parent: directory, level, position: index + 1, siblingCount: data.entries.length, entry }
        rows.push(row)
        items.push({ row })
        if (entry.kind === "directory" && openPaths.has(path)) collect(path, level + 1)
      }
    }
    if (!data?.entries.length || data.truncated) items.push({ directory, level })
  }
  collect("", 1)

  const currentPath = rows.some(row => row.path === focusedPath) ? focusedPath : rows[0]?.path
  const focusRow = (row: TreeRow | undefined) => {
    if (!row) return
    setFocusedPath(row.path)
    rowElements.current.get(row.path)?.focus()
  }
  const runAction = async (action: () => Promise<void>) => {
    setActionError(undefined)
    try {
      await action()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "File action failed.")
    }
  }
  const activate = (row: TreeRow, action?: FileAction) => {
    if (row.entry.kind === "directory") setExpanded(projectId, row.path, !openPaths.has(row.path))
    else {
      if (row.entry.previewable && (!action || action === "preview")) setSelectedPath(row.path)
      void runAction(() => onOpenFile(row.path, row.entry.previewable, action))
    }
  }
  const copyPath = (path: string) => void runAction(async () => {
    if (!await copyTextToClipboard(path)) throw new Error("Couldn’t copy the relative path.")
  })
  const reveal = (path: string) => {
    onShowFiles?.()
    setActionError(undefined)
    const parts = path.split("/")
    for (let index = 1; index < parts.length; index++) {
      setExpanded(projectId, parts.slice(0, index).join("/"), true)
    }
    setRevealPath(path)
  }
  useEffect(() => {
    if (!revealPath) return
    const row = rowElements.current.get(revealPath)
    // Wait for the context menu to finish restoring its trigger focus.
    const frame = requestAnimationFrame(() => {
      if (row) {
        setSelectedPath(revealPath)
        setFocusedPath(revealPath)
        row.focus({ preventScroll: true })
        row.scrollIntoView({ block: "nearest" })
        setRevealPath(undefined)
        return
      }
      const parts = revealPath.split("/")
      for (let index = 0; index < parts.length; index++) {
        const directory = parts.slice(0, index).join("/")
        const state = Object.hasOwn(directories, directory) ? directories[directory] : undefined
        if (state?.error || (state?.data && !state.data.entries.some(entry => entry.name === parts[index]))) {
          setActionError("This output isn’t available in the current tree.")
          setRevealPath(undefined)
          return
        }
        if (!state?.data) return
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [directories, expanded, revealPath])

  const onTreeKey = (event: KeyboardEvent<HTMLButtonElement>, row: TreeRow) => {
    const index = rows.indexOf(row)
    switch (event.key) {
      case "ArrowUp": focusRow(rows[index - 1]); break
      case "ArrowDown": focusRow(rows[index + 1]); break
      case "ArrowRight":
        if (row.entry.kind === "directory") {
          if (!openPaths.has(row.path)) setExpanded(projectId, row.path, true)
          else if (rows[index + 1]?.parent === row.path) focusRow(rows[index + 1])
        }
        break
      case "ArrowLeft":
        if (openPaths.has(row.path)) setExpanded(projectId, row.path, false)
        else focusRow(rows.find(item => item.path === row.parent))
        break
      case "Home": focusRow(rows[0]); break
      case "End": focusRow(rows.at(-1)); break
      case "F10":
      case "ContextMenu": {
        openFileContextMenu(event)
        return
      }
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return <div className="flex h-full min-h-0 flex-col border-l border-border bg-background min-w-0">
    <div className="flex h-[49px] shrink-0 items-center gap-2 border-b border-border px-3">
      {outputsOnly ? <Layers className="size-4 shrink-0" /> : <FolderTree className="size-4 shrink-0" />}
      <span className="flex-1 truncate text-sm font-medium" title={projectTitle}>{outputsOnly ? "Outputs · " : ""}{projectTitle}</span>
      <Button variant="ghost" size="icon" className="size-8" aria-label={outputsOnly ? "Refresh outputs" : "Refresh files"} title={outputsOnly ? "Refresh outputs" : "Refresh files"}
        disabled={refreshing} aria-busy={refreshing} onClick={refresh}>
        <RefreshCw className={refreshing ? "size-4 animate-spin" : "size-4"} />
      </Button>
      <Button variant="ghost" size="icon" className="size-8" aria-label={outputsOnly ? "Close outputs" : "Close files"} title={outputsOnly ? "Close outputs" : "Close files"} onClick={onClose}><X className="size-4" /></Button>
    </div>
    {actionError && <p role="alert" className="px-3 py-2 text-xs text-destructive">{actionError}</p>}
    {outputsOnly ? <>
      <div className="flex gap-1 border-b p-2 text-sm">
        {conversationId && <button className="rounded-lg px-3 py-1.5 aria-pressed:bg-muted" aria-pressed={!workspace}
          onClick={() => { if (workspace) { setWorkspace(false); setPages([]); setOutputs(undefined) } }}>This Chat</button>}
        <button className="rounded-lg px-3 py-1.5 aria-pressed:bg-muted" aria-pressed={workspace}
          onClick={() => { if (!workspace) { setWorkspace(true); setPages([]); setOutputs(undefined) } }}>Workspace</button>
      </div>
      {scanFailed && <p role="alert" className="px-4 text-sm text-destructive">Couldn’t load deliveries. Refresh to retry.</p>}
      {!scanFailed && !outputsLoading && !outputs?.items.length && <p className="px-4 text-sm text-muted-foreground">No files linked in final replies yet.</p>}
      <FilesOutputs onGoToMessage={onGoToMessage} onRemove={allowRemoval ? item => void runAction(async () => {
        if (!window.confirm("Remove this file from Outputs across this workspace? The file and messages will stay in place.")) return
        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/artifacts/remove`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: item.path }),
        })
        if (!response.ok) throw new Error("Couldn’t remove this output.")
        setPages([])
        refresh()
      }) : undefined} projectTitle={projectTitle} data={outputs} loading={outputsLoading} capabilities={capabilities}
      onActivate={(item, action) => void runAction(() => onOpenFile(item.path, item.previewable, action))}
      onCopy={copyPath} onShowInTree={reveal} />
      {(offset > 0 || outputs?.nextOffset !== undefined) && <div className="flex justify-between border-t p-3 text-sm">
        <button disabled={outputsLoading || !offset} className="disabled:opacity-40" onClick={() => { setPages(pages.slice(0, -1)); setOutputs(undefined) }}>Newer</button>
        <button disabled={outputsLoading || outputs?.nextOffset === undefined} className="disabled:opacity-40" onClick={() => { setPages([...pages, outputs!.nextOffset!]); setOutputs(undefined) }}>Older</button>
      </div>}
    </> :
    <div role="tree" aria-label="Workspace files" className="min-h-0 flex-1 overflow-y-auto p-2">
      {items.map(item => {
        if ("row" in item) {
          const { row } = item
          const folder = row.entry.kind === "directory"
          const isOpen = openPaths.has(row.path)
          const Chevron = isOpen ? ChevronDown : ChevronRight
          const appearance = folder ? undefined : getTreeFileAppearance(row.entry.name)
          const Icon = appearance?.icon ?? (isOpen ? FolderOpen : Folder)
          return <ContextMenu key={row.path}>
            <ContextMenuTrigger asChild>
              <button type="button" role="treeitem" aria-level={row.level} aria-expanded={folder ? isOpen : undefined}
                aria-selected={folder || !selectedPath ? undefined : selectedPath === row.path} aria-posinset={row.position} aria-setsize={row.siblingCount} tabIndex={currentPath === row.path ? 0 : -1}
                ref={node => { if (node) rowElements.current.set(row.path, node); else rowElements.current.delete(row.path) }}
                onFocus={() => setFocusedPath(row.path)} onKeyDown={event => onTreeKey(event, row)}
                onClick={() => activate(row)} title={row.entry.name}
                style={{ paddingInlineStart: 8 + (row.level - 1) * 16 }}
                className={`flex h-8 w-full items-center gap-1.5 rounded pr-2 text-left text-sm hover:bg-muted focus-visible:bg-muted ${
                  folder ? "focus-visible:outline-none" : "aria-selected:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                }`}
              >
                {folder ? <Chevron className="size-3.5 shrink-0 text-muted-foreground" /> : <span className="w-3.5 shrink-0" />}
                <Icon aria-hidden="true" className={`size-4 shrink-0 ${appearance?.iconClass ?? "text-muted-foreground"}`} />
                <span className={`truncate ${appearance?.labelClass ?? ""}`}>{row.entry.name}</span>
              </button>
            </ContextMenuTrigger>
            <OpenExternalContextMenuContent
              local={!folder && capabilities?.local === true} isMac={capabilities?.isMac ?? false}
              onPreview={!folder && row.entry.previewable ? () => activate(row, "preview") : undefined}
              onDownload={!folder && capabilities?.local === false && !capabilities.error ? () => activate(row, "download") : undefined}
              onOpenExternal={action => activate(row, action)}
              onCopyRelativePath={() => copyPath(row.path)}
            />
          </ContextMenu>
        }

        const state = Object.hasOwn(directories, item.directory) ? directories[item.directory] : undefined
        return <div key={`status:${item.directory}`} role="none" className="px-2 py-1 text-xs text-muted-foreground"
          style={{ paddingInlineStart: 16 + (item.level - 1) * 16 }}>
          {state?.error ? <div role="status">
            {state.error} <button type="button" className="underline" onClick={() => load(item.directory, true)}>Retry</button>
          </div> : state?.data ? <p role="status">
            {state.data.truncated ? `Showing first ${PROJECT_TREE_MAX_ENTRIES} items` : "Empty folder"}
          </p> : <div role="status" aria-label="Loading folder" className="space-y-2 py-2">
            <div className="h-3 w-24 animate-pulse rounded bg-muted" />
            <div className="h-3 w-32 animate-pulse rounded bg-muted" />
          </div>}
        </div>
      })}
    </div>}
  </div>
}
