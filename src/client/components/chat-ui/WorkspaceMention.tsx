import { Monitor } from "lucide-react"
import type { WorkspaceTarget } from "../../../shared/workspace-target"

type Props = {
  target: WorkspaceTarget
  disabled: boolean
  onRemove: () => void
}

export function WorkspaceMention({ target, disabled, onRemove }: Props) {
  const machine = [target.machine, target.disambiguator].filter(Boolean).join(" · ")
  const label = `@${target.name} · ${machine}`
  const hint = "Sending allows this chat to delegate to this workspace."

  return (
    <div className="mx-auto mb-2 max-w-[840px] px-2 text-sm">
      <button
        type="button"
        disabled={disabled}
        className="flex max-w-full items-center gap-2 rounded-full bg-primary px-3 py-1.5 font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        title={`${label}\n${hint} Click to remove before sending.`}
        aria-label={`Remove destination ${label}`}
        aria-description={hint}
        onClick={onRemove}
      >
        <span className="min-w-0 truncate">@{target.name}</span>
        <span className="flex min-w-0 max-w-[min(45vw,19rem)] items-center gap-1.5 border-l border-current/30 pl-2 text-xs font-normal">
          <Monitor aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{machine}</span>
        </span>
        <span aria-hidden="true" className="shrink-0 text-lg leading-none">×</span>
      </button>
    </div>
  )
}
