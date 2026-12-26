import type { StillOnStatus } from "../../shared/types"
import { showsChatSpinner } from "../../shared/chat-activity"
import { timingSafeEqual } from "node:crypto"

export const ACTIVE_CHAT_MESSAGE = "Wait for conversations with a spinner in the sidebar to finish, or stop them before updating."

export function hasSpinningChat(statuses: ReadonlyMap<string, StillOnStatus>) {
  for (const status of statuses.values()) if (showsChatSpinner(status)) return true
  return false
}

export function createManagedAppControl(options: {
  instance?: string
  secret?: string
  verifying?: boolean
  busy: () => boolean | string[]
  chatStatuses: () => ReadonlyMap<string, StillOnStatus>
  maintenanceBusy?: () => boolean
  onResume?: () => void
  shutdown: (interruptWork: boolean) => Promise<void>
}) {
  let paused = Boolean(options.instance && options.secret && options.verifying)
  let stopping = false
  return {
    get paused() { return paused },
    get instance() { return options.instance && options.secret ? options.instance : undefined },
    handle(request: Request, address: string | undefined): Response | null {
      const pathname = new URL(request.url).pathname
      if (!pathname.startsWith("/_stillon/update/")) return null
      const authorization = Buffer.from(request.headers.get("authorization") ?? "")
      const expected = Buffer.from(`Bearer ${options.secret ?? ""}`)
      if (!options.secret || !options.instance || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address ?? "")
        || authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
        return new Response(null, { status: 403 })
      }
      if (request.method !== "POST") return new Response(null, { status: 405 })
      const interruptWork = request.headers.get("x-stillon-interrupt-work") === "1"
      const blockers = () => {
        if (interruptWork) {
          if (hasSpinningChat(options.chatStatuses())) return ["active-conversation"]
          return options.maintenanceBusy?.() ? ["maintenance"] : []
        }
        const work = options.busy()
        return Array.isArray(work) ? work : work ? ["active-work"] : []
      }
      if (pathname === "/_stillon/update/check") {
        const reasons = blockers()
        return reasons.length ? Response.json({ busy: true, reasons }, { status: 409 }) : Response.json({ busy: false })
      }
      if (pathname === "/_stillon/update/resume") {
        if (stopping) return new Response(null, { status: 409 })
        if (paused) { paused = false; options.onResume?.() }
        return Response.json({ ok: true })
      }
      if (pathname !== "/_stillon/update/pause") return new Response(null, { status: 404 })
      const reasons = blockers()
      if (reasons.length) return Response.json({ reasons, error: "Active work must finish before updating." }, { status: 409 })
      if (stopping) return Response.json({ ok: true })
      stopping = true
      paused = true
      // Respond before closing the listener, so the controller can verify consent.
      setTimeout(() => { void options.shutdown(interruptWork) }, 0)
      return Response.json({ ok: true })
    },
  }
}
