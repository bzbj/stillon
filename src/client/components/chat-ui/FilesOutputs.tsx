import { useEffect, useId, useState, type KeyboardEvent } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import { DEFAULT_ARTIFACT_LIMIT, type ProjectArtifact, type ProjectArtifactsResponse } from "../../../shared/project-artifacts"
import type { LinkCapabilities } from "../../lib/linkCapabilities"
import { useRightSidebarStore } from "../../stores/rightSidebarStore"
import { getTreeFileAppearance } from "../file-prominence-icons"
import { OpenExternalContextMenuContent, type FileAction } from "../open-external-menu"
import { ContextMenu, ContextMenuTrigger } from "../ui/context-menu"

const visibleCount = 6
const relativeTime = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" })

function modifiedLabel(timestamp: number) {
  const seconds = (timestamp - Date.now()) / 1000
  for (const [unit, duration] of [["day", 86400], ["hour", 3600], ["minute", 60]] as const) {
    if (Math.abs(seconds) >= duration) return relativeTime.format(Math.trunc(seconds / duration), unit)
  }
  return "just now"
}

export function openFileContextMenu(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "ContextMenu" && (event.key !== "F10" || !event.shiftKey)) return
  const rect = event.currentTarget.getBoundingClientRect()
  event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, cancelable: true, clientX: rect.left, clientY: rect.bottom,
  }))
  event.preventDefault()
  event.stopPropagation()
}

type Props = {
  projectId: string
  projectTitle: string
  refreshVersion: number
  capabilities?: LinkCapabilities
  onActivate: (item: ProjectArtifact, action?: FileAction) => void
  onCopy: (path: string) => void
  onShowInTree: (path: string) => void
}

export function FilesOutputs({ projectId, projectTitle, refreshVersion, capabilities, onActivate, onCopy, onShowInTree }: Props) {
  const [data, setData] = useState<ProjectArtifactsResponse>()
  const [loading, setLoading] = useState(true)
  const [all, setAll] = useState(false)
  const collapsed = useRightSidebarStore(state => state.projectFiles[projectId]?.outputsCollapsed ?? false)
  const setCollapsed = useRightSidebarStore(state => state.setOutputsCollapsed)
  const listId = useId()

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void (async () => {
      try {
        const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/artifacts?limit=${DEFAULT_ARTIFACT_LIMIT}`, {
          cache: "no-store", signal: controller.signal,
        })
        if (!response.ok) return
        const result = await response.json() as ProjectArtifactsResponse
        if (!controller.signal.aborted) setData(result)
      } catch {
        // The directory tree stays usable if the optional scan fails.
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [projectId, refreshVersion])

  if (!data?.items.length && !data?.partial) {
    if (!loading) return null
    return <div role="status" aria-label="Loading outputs" className="space-y-2 border-b border-border px-4 py-3">
      <div className="h-3 w-32 animate-pulse rounded bg-muted" />
      <div className="h-3 w-48 animate-pulse rounded bg-muted" />
    </div>
  }

  const items = data.items.slice(0, all ? DEFAULT_ARTIFACT_LIMIT : visibleCount)
  const Chevron = collapsed ? ChevronRight : ChevronDown
  return <section aria-label="Workspace outputs" className="flex max-h-[40%] min-h-0 shrink-0 flex-col border-b border-border">
    <button type="button" aria-controls={listId} aria-expanded={!collapsed} onClick={() => setCollapsed(projectId, !collapsed)}
      className="flex shrink-0 items-center gap-2 px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
      <Chevron aria-hidden="true" className="size-4 text-muted-foreground" />
      <span className="font-medium">Outputs</span>
      <span className="text-xs text-muted-foreground">{data.items.length}</span>
    </button>
    <div id={listId} hidden={collapsed} className="min-h-0 overflow-y-auto px-2 pb-2">
      <ul role="list" aria-label="Outputs">
        {items.map(item => {
          const slash = item.path.lastIndexOf("/")
          const parent = slash < 0 ? "" : item.path.slice(0, slash)
          const title = /^index\.html?$/i.test(item.name) ? parent.split("/").at(-1) || projectTitle : item.name
          const appearance = getTreeFileAppearance(item.name)
          const Icon = appearance.icon
          return <li key={item.path}>
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button type="button" aria-label={title} title={item.path} onClick={() => onActivate(item)} onKeyDown={openFileContextMenu}
                  className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                  <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${appearance.iconClass}`} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${appearance.labelClass}`}>{title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{parent || projectTitle} · {modifiedLabel(item.mtimeMs)}</span>
                  </span>
                </button>
              </ContextMenuTrigger>
              <OpenExternalContextMenuContent local={capabilities?.local === true} isMac={capabilities?.isMac ?? false}
                onOpenExternal={action => onActivate(item, action)}
                onPreview={item.previewable ? () => onActivate(item, "preview") : undefined}
                onDownload={capabilities?.local === false && !capabilities.error ? () => onActivate(item, "download") : undefined}
                onCopyRelativePath={() => onCopy(item.path)} onShowInTree={() => onShowInTree(item.path)} />
            </ContextMenu>
          </li>
        })}
      </ul>
      {!all && data.items.length > visibleCount && <button type="button" className="px-2 py-1 text-xs underline"
        onClick={() => setAll(true)}>Show all ({data.items.length})</button>}
      {data.partial && <p className="px-2 pt-1 text-xs text-muted-foreground">Some folders were skipped</p>}
    </div>
  </section>
}
