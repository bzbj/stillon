import { useLayoutEffect, useRef } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import type { AgentPermissionMode, ModelOptions } from "../../shared/types"
import type { WorkspaceTarget } from "../../shared/workspace-target"
import type { StillOnState } from "./useStillOnState"

export function useWorkspaceDispatch(
  socket: StillOnState["socket"],
  projectId: string | null | undefined,
  chatId?: string | null,
  onDelivered?: () => Promise<void>,
) {
  const navigate = useNavigate()
  const { key } = useLocation()
  const draft = useRef<{ requestId: string; chatId: string } | null>(null)
  const active = useRef<object | null>(null)
  useLayoutEffect(() => {
    active.current = {}
    return () => { active.current = null }
  }, [key, projectId, chatId])

  if (!projectId) return undefined
  return async (target: WorkspaceTarget, text: string, requestId: string, options: { provider:string; model:string; permissionMode:AgentPermissionMode; modelOptions:ModelOptions }) => {
    const source = active.current
    let parent = chatId
    if (!parent) {
      // Retry an unconfirmed delivery in the same source conversation.
      if (draft.current?.requestId !== requestId) {
        const created = await socket.command<{ chatId: string }>({ type: "chat.create", projectId })
        draft.current = { requestId, chatId: created.chatId }
      }
      parent = draft.current.chatId
    }
    const response = await fetch("/api/chats/" + encodeURIComponent(parent) + "/workspace-dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session:true, ...options, requestId, text, hostId: target.hostId, workspaceId: target.workspaceId,
        label: [target.machine, target.name, target.disambiguator].filter(Boolean).join(" · "),
      }),
    })
    const result = await response.json()
    if (!response.ok || result.chatId !== parent) throw Error(result.error ?? "Delivery unconfirmed")
    if (active.current !== source) return
    if (chatId) await onDelivered?.()
    else navigate("/chat/" + parent)
  }
}
