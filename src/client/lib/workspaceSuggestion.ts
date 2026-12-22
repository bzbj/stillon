export function workspaceSuggestion(count: number, setup: boolean, nextOrganize: number, offerDreaming: boolean) {
  if (count === 0 && setup) return "setup"
  if (count >= 20 && offerDreaming) return "dreaming"
  if (count >= Math.max(5, nextOrganize)) return "organize"
  return null
}

import type { SidebarProjectGroup } from "../../shared/types"

export function conversationCount(project: SidebarProjectGroup) {
  if (project.chatPage) return project.chatPage.total + project.chatPage.archivedTotal
  return (project.chats.length || project.previewChats.length + project.olderChats.length) + (project.archivedChats?.length ?? 0)
}

export function deferOrganization(id: string, count: number) {
  try { localStorage.setItem("stillon.organize.next." + id, String(count + 20)) } catch { /* Browser storage disabled. */ }
}
