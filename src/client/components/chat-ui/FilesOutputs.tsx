import { type KeyboardEvent } from "react"
import { type ProjectArtifact, type ProjectArtifactsResponse } from "../../../shared/project-artifacts"
import type { LinkCapabilities } from "../../lib/linkCapabilities"
import { getTreeFileAppearance } from "../file-prominence-icons"
import { OpenExternalContextMenuContent, type FileAction } from "../open-external-menu"
import { ContextMenu, ContextMenuTrigger } from "../ui/context-menu"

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
  data?: ProjectArtifactsResponse
  loading: boolean
  capabilities?: LinkCapabilities
  onActivate: (item: ProjectArtifact, action?: FileAction) => void
  onCopy: (path: string) => void
  onShowInTree: (path: string) => void
}

export function FilesOutputs({ projectId, projectTitle, data, loading, capabilities, onActivate, onCopy, onShowInTree }: Props) {
  if (!data?.items.length && !data?.partial) {
    if (!loading) return null
    return <div role="status" aria-label="Loading outputs" className="space-y-2 border-b border-border px-4 py-3">
      <div className="h-3 w-32 animate-pulse rounded bg-muted" />
      <div className="h-3 w-48 animate-pulse rounded bg-muted" />
    </div>
  }

  return <section aria-label="Workspace outputs" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
      <ul role="list" aria-label="Outputs">
        {data.items.map(item => {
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
      {data.partial && <p className="px-2 pt-1 text-xs text-muted-foreground">Some folders were skipped</p>}
  </section>
}
