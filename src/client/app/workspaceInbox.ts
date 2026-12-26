import type { TaskCard, WorkspaceActivity } from "../../shared/task-followup"
import type { WorkspaceConnection, WorkspaceProposal } from "../../shared/workspace-target"

export type WorkspaceInbox = {
  changeEvents?: 1
  connection?: WorkspaceConnection
  origins?: { message: string; label: string; url?: string }[]
  activity?: WorkspaceActivity[]
  cards: TaskCard[]
  proposal: WorkspaceProposal | null
  links: { task: string; label: string; url: string }[]
}

const eventName = "workspace-replies"
export function updateWorkspaceReplies(chat: string) {
  window.dispatchEvent(new CustomEvent(eventName, { detail: chat }))
}

export function inboxDelay(inbox: WorkspaceInbox, running: boolean, connected: boolean) {
  const legacy = !connected || inbox.changeEvents !== 1
  return (legacy && running) || inbox.proposal || inbox.cards.some(card => card.delivery === "waiting") ? 1800 : 30000
}

// One reader per displayed chat. Notifications carry no payload and never authorize a read.
export function watchWorkspaceInbox(chat: string, apply: (value?: WorkspaceInbox) => void) {
  let timer: number | undefined
  let request: AbortController | undefined
  let dirty = false
  let stopped = false
  let running = false
  let connected = false
  let supportsEvents = false

  function schedule(ms: number) {
    window.clearTimeout(timer)
    if (!stopped && !document.hidden) timer = window.setTimeout(refresh, ms)
  }

  async function refresh() {
    if (stopped || document.hidden) return
    window.clearTimeout(timer)
    if (request) {
      dirty = true
      return
    }
    dirty = false
    const current = request = new AbortController()
    const timeout = window.setTimeout(() => current.abort(), 15000)
    let delay = 5000
    try {
      const response = await fetch("/api/chats/" + encodeURIComponent(chat) + "/workspace-dispatch", {
        cache: "no-store", signal: current.signal,
      })
      if (current.signal.aborted) return
      if (!response.ok) {
        if ([401, 403, 404, 410].includes(response.status)) {
          stopped = true
          apply()
        }
        return
      }
      const value: WorkspaceInbox = await response.json()
      if (current.signal.aborted) return
      supportsEvents = value.changeEvents === 1
      apply(value)
      delay = inboxDelay(value, running, connected)
    } catch {
      // Keep the previous state on a transient error and retry in five seconds.
    } finally {
      window.clearTimeout(timeout)
      request = undefined
      schedule(dirty ? 0 : delay)
    }
  }

  function wake(event: Event) {
    if (event.type === eventName && (event as CustomEvent<string>).detail !== chat) return
    if (document.hidden) {
      window.clearTimeout(timer)
      request?.abort()
    } else if (request) dirty = true
    else schedule(30) // Coalesce focus, visibility and adjacent notifications.
  }

  window.addEventListener(eventName, wake)
  window.addEventListener("focus", wake)
  document.addEventListener("visibilitychange", wake)
  void refresh()

  return {
    refresh,
    status(active: boolean, online: boolean) {
      const legacy = !supportsEvents || !online
      const changed = connected !== online || (legacy && running !== active)
      running = active
      connected = online
      if (changed && !request) schedule(30)
    },
    dispose() {
      stopped = true
      window.clearTimeout(timer)
      request?.abort()
      window.removeEventListener(eventName, wake)
      window.removeEventListener("focus", wake)
      document.removeEventListener("visibilitychange", wake)
    },
  }
}
