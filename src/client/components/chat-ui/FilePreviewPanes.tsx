import type { ReactNode } from "react"

// Keep both slots mounted when switching between a split view and one pane.
// Below the minimum combined width, closing the preview reveals the same tree.
export function FilePreviewPanes({ files, preview }: { files: ReactNode; preview: ReactNode }) {
  return (
    <div className="@container flex h-full min-h-0 min-w-0">
      {files && (
        <div data-files-pane="" className={preview
          ? "hidden min-w-0 shrink-0 overflow-hidden @[570px]:block @[570px]:w-[clamp(200px,38%,280px)] @[570px]:max-w-[calc(100%-370px)]"
          : "min-w-0 flex-1"}>
          {files}
        </div>
      )}
      {preview && <div data-preview-pane="" className="min-w-0 flex-1 overflow-hidden">{preview}</div>}
    </div>
  )
}
