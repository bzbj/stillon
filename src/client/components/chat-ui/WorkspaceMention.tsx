import { X } from "lucide-react"
import type { WorkspaceConnection } from "../../../shared/workspace-target"

interface Props {
  target: WorkspaceConnection
  disabled: boolean
  onRemove: () => void
}

export function WorkspaceMention({ target, disabled, onRemove }: Props) {
  const label = [target.name, target.machine, target.disambiguator].filter(Boolean).join(" · ")
  return (
    <div className="mx-auto mb-2 max-w-[840px] px-1">
      <div className="flex min-h-[38px] w-fit max-w-full items-center gap-2 rounded-full border bg-background pl-3 text-sm">
        <span className="shrink-0 text-muted-foreground">Collaborate with</span>
        <strong className="min-w-0 font-semibold [overflow-wrap:anywhere]" title={label}>{target.name}</strong>
        <button type="button" disabled={disabled} onClick={onRemove}
          className="-ml-1 grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          aria-label={"Disconnect " + label}>
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  )
}
