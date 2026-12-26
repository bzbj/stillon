import { useLayoutEffect, useRef } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import type { WorkspaceTarget } from "../../shared/workspace-target"
import { useChatInputStore } from "../stores/chatInputStore"
import { NEW_CHAT_COMPOSER_ID, useChatPreferencesStore } from "../stores/chatPreferencesStore"
import { updateWorkspaceReplies } from "./workspaceInbox"
import type { StillOnState } from "./useStillOnState"

export type WorkspaceDispatch = (action: { target: WorkspaceTarget; requestId: string }) => Promise<void>

export function useWorkspaceDispatch(
  socket: StillOnState["socket"],
  projectId: string | null | undefined,
  chatId?: string | null,
  onDelivered?: () => Promise<void>,
): WorkspaceDispatch | undefined {
  const navigate = useNavigate()
  const { key } = useLocation()
  const draft = useRef<{ requestId: string; chatId: string } | null>(null)
  const active = useRef<object | null>(null)
  useLayoutEffect(() => {
    active.current = {}
    return () => { active.current = null }
  }, [key, projectId, chatId])

  if (!projectId) return undefined
  return async action => {
    const { requestId, target } = action
    const source = active.current
    let parent = chatId
    if (!parent) {
      // Retry an unconfirmed delivery in the same source conversation.
      if (draft.current?.requestId !== requestId) {
        const created = await socket.command<{ chatId: string }>({ type: "chat.create", projectId })
        if (!source || source !== active.current) return
        draft.current = { requestId, chatId: created.chatId }
      }
      parent = draft.current.chatId
    }
    const response = await fetch("/api/chats/" + encodeURIComponent(parent) + "/workspace-dispatch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        select: true, requestId, collaboration: target.collaboration, hostId: target.hostId,
        workspaceId: target.workspaceId,
        label: [target.machine,target.name,target.disambiguator].filter(Boolean).join(" · "),
      }),
    }).catch(error => {
      if (chatId) updateWorkspaceReplies(chatId)
      throw error
    })
    const result = await response.json()
    if (!response.ok || result.chatId !== parent) {
      if (chatId) updateWorkspaceReplies(chatId)
      throw Error(result.error ?? "Could not confirm workspace access.")
    }
    if (active.current !== source) return
    if (chatId) await onDelivered?.()
    else {
      // Home has no chat ID yet. Move only this composer's local draft into the new chat.
      const home = "home:" + projectId
      const drafts = useChatInputStore.getState()
      drafts.setDraft(parent, drafts.getDraft(home))
      drafts.setAttachmentDrafts(parent, drafts.getAttachmentDrafts(home))
      drafts.clearDraft(home)
      drafts.clearAttachmentDrafts(home)
      const prefs = useChatPreferencesStore.getState()
      prefs.setComposerState(parent, prefs.getComposerState(NEW_CHAT_COMPOSER_ID))
      navigate("/chat/" + parent)
    }
  }
}
