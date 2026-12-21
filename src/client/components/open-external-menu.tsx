import { getLinkActions } from "../../shared/link-actions"
import { Copy, Download, Eye, FolderTree, FolderOpen, SquareArrowOutUpRight } from "lucide-react"
import type { OpenExternalAction } from "../../shared/protocol"
import { ContextMenuContent, ContextMenuItem } from "./ui/context-menu"

export type FileAction = "preview" | "open_default" | "download" | "open_finder"
export function fileActionItems({ local, isMac, preview, download }: {
  local: boolean; isMac: boolean; preview: boolean; download: boolean
}): Array<{action: FileAction; label: string}> {
  return getLinkActions({ kind: "file", local, isMac, renderer: preview ? "text" : undefined, canDownload: download }).actions

}
const icons = {preview: Eye, open_default: SquareArrowOutUpRight, download: Download, open_finder: FolderOpen}

export function OpenExternalContextMenuContent({
  isMac, local = true, onOpenExternal, onPreview, onDownload, onCopyRelativePath, onShowInTree,
}: {
  isMac: boolean
  local?: boolean
  onShowInTree?: () => void
  onCopyRelativePath?: () => void
  onOpenExternal: (action: Extract<OpenExternalAction, "open_default" | "open_finder">) => void
  onPreview?: () => void
  onDownload?: () => void
}) {
  const items = fileActionItems({local,isMac,preview:Boolean(onPreview),download:Boolean(onDownload)})
  return <ContextMenuContent className="rounded-lg p-1">
    {items.map(({action,label}) => {
      const Icon=icons[action]
      return <ContextMenuItem key={action} onSelect={event => {
        event.preventDefault()
        if(action==="preview") onPreview?.()
        else if(action==="download") onDownload?.()
        else onOpenExternal(action)
      }}><Icon className="size-4" />{label}</ContextMenuItem>
    })}
    {onShowInTree && <ContextMenuItem onSelect={onShowInTree}><FolderTree className="size-4" />Show in Files</ContextMenuItem>}
    {onCopyRelativePath && <ContextMenuItem onSelect={onCopyRelativePath}><Copy className="size-4" />Copy relative path</ContextMenuItem>}
  </ContextMenuContent>
}
