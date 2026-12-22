import { useWorkspaceSharingStore } from "../stores/workspaceSharingStore"
import { defaultWorkspaceStatusBadges, defaultWorkspaceAvatars, workspaceAvatarChoice, type WorkspaceAvatarChoice, type WorkspaceAvatars } from "../../shared/workspace-avatars"
import { useWorkspaceAvatarsStore } from "../stores/workspaceAvatarsStore"
import { cn } from "../lib/utils"
import { useOptionalAppearance } from "../hooks/useAppearance"

export function AvatarArtwork({ config, choice, className, label }: {
  config: WorkspaceAvatars; choice: WorkspaceAvatarChoice; className?: string; label?: string
}) {
  const shape = config.shapes.find(shape => shape.id === choice.shape) ?? config.shapes[0]!
  return <svg viewBox="0 0 64 64" className={className} aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label} data-avatar-shape={shape.id} data-avatar-color={choice.color}>
    <path d={shape.body} fill={choice.color} />
    <path data-avatar-eyes="" d={shape.eyes} fill="none" stroke="#fff" strokeWidth={shape.eyeWidth} strokeLinecap="round" />
  </svg>
}

export interface WorkspaceActivity {
  working: boolean
  unreadResult: boolean
  attention: boolean
}

export function useWorkspaceColor(id?: string) {
  const config = useWorkspaceAvatarsStore(state => state.config)
  const safe = useOptionalAppearance()?.safeMode
  return id ? workspaceAvatarChoice(safe ? defaultWorkspaceAvatars() : config, id).color : undefined
}

export function WorkspaceAvatar({ workspaceId, className, activity, label = "Workspace" }: {
  workspaceId: string; className?: string; activity?: WorkspaceActivity; label?: string
}) {
  const sharing = useWorkspaceSharingStore(state => state.view)
  const members = sharing?.workspaces.find(w => w.workspaceId === workspaceId)?.members ?? []
  const shared = sharing?.mode === "guest" ? sharing.workspaceId === workspaceId : members.length > 0
  const sharedDescription = sharing?.mode === "guest" ? "Shared workspace" : members.some(m => m.status === "joined") ? `Shared · ${members.filter(m => m.status === "joined").length} people` : "Sharing invitation pending"
  const saved = useWorkspaceAvatarsStore(state => state.config)
  const safeMode = useOptionalAppearance()?.safeMode
  const config = safeMode ? defaultWorkspaceAvatars() : saved
  const artwork = <AvatarArtwork config={config} choice={workspaceAvatarChoice(config, workspaceId)} className={activity || shared ? "size-full" : className} />
  if (!activity && !shared) return artwork
  const badges = config.statusBadges ?? defaultWorkspaceStatusBadges()
  const topBadge = activity?.working ? "working" : activity?.attention ? "attention" : null
  const badge = (kind: keyof typeof badges, description: string) => (
    <span key={kind} data-stillon-part="workspace-avatar-status" data-status={kind} role="img" aria-label={description} title={description}
      style={{ backgroundColor: badges[kind].background, color: badges[kind].foreground }}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d={badges[kind].mark} fill="none" stroke="currentColor" strokeWidth={kind === "complete" ? 2.3 : 2.8} strokeLinecap="round" strokeLinejoin="round" /></svg>
    </span>
  )
  return <span data-stillon-part="workspace-avatar" className={cn("relative inline-flex overflow-visible", className)}>
    {artwork}
    {shared ? <span data-stillon-part="workspace-avatar-companion" title={sharedDescription} role="img" aria-label={sharedDescription}><AvatarArtwork config={config} choice={workspaceAvatarChoice(config, workspaceId)} className="size-full opacity-75" /></span> : null}
    {topBadge ? badge(topBadge, activity?.working ? `${label} is working` : `${label} needs your attention`) : null}
    {activity?.unreadResult ? badge("complete", `${label} has new results to read`) : null}
  </span>
}
