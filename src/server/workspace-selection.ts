import { z } from "zod"
import { randomUUID } from "node:crypto"
import { targetKey, type WorkspaceTarget, type WorkspaceProposal } from "../shared/workspace-target"
import type { EventStore } from "./event-store"
import type { WorkspaceEvents } from "./workspace-events"
import { workspaceCatalog } from "./workspace-description"
import { workspace } from "./conversation-api"

const entry = z.object({
  workspaceId: workspace,
  workspaceName: z.string(),
  description: z.string().optional(),
})
const machine = z.object({
  hostName: z.string(),
  hostId: z.string().regex(/^[a-f0-9]{32}$/),
  online: z.boolean(),
})
const catalog = z.object({
  textDelivery: z.literal(1).optional(),
  computers: z.array(machine.extend({ workspaces: z.array(entry), status: z.string() })),
  sharedWorkspaces: z.array(machine.merge(entry).extend({teamAt:z.number().optional()})),
})
export const selection = z
  .object({
    workspaceId: workspace,
    hostId: machine.shape.hostId.optional(),
    requestId: z.string().uuid(),
    text: z.string().trim().min(1).max(12000),
    label: z.string().min(1).max(1024),
  })
  .strict()

type Proposal = { view: WorkspaceProposal; valid: () => boolean; settle: (allow: boolean) => void }

export class WorkspaceSelection {
  private pending = new Map<string, Proposal>()
  constructor(
    private store: EventStore,
    private events: WorkspaceEvents,
    private remote: (payload: Record<string, unknown>, valid: () => boolean) => Promise<Response>,
  ) {
    events.db.exec(`CREATE TABLE IF NOT EXISTS workspace_grant(
      parent TEXT, source TEXT, request TEXT, fingerprint TEXT, target TEXT, label TEXT,
      PRIMARY KEY(parent, request))`)
  }

  grant(chat: string) {
    const source = this.store.requireChat(chat)
    if (source.archivedAt) return
    const row = this.events.db.query<{target:string;label:string},[string,string]>(
      "SELECT target,label FROM workspace_grant WHERE parent=? AND source=? ORDER BY rowid DESC LIMIT 1"
    ).get(chat,source.projectId)
    if (!row) return
    const shared = row.target.startsWith("team:")
    const [hostId,workspaceId] = (shared ? row.target.slice(5) : row.target).split(":")
    return {...(shared ? {shared:true} : {}),workspaceId:workspaceId!, ...(hostId ? {hostId} : {}), label:row.label}
  }

  async targets(connected: boolean, valid: () => boolean) {
    const targets: WorkspaceTarget[] = []
    let partial = false
    if (!connected) {
      for (const w of workspaceCatalog(this.store)) {
        targets.push({
          workspaceId: w.id,
          name: w.title,
          description: w.description,
          machine: "This computer",
        })
      }
    } else {
      const response = await this.remote({ operation: "catalog", chat: "picker" }, valid)
      if (!response.ok) throw Error("Connect unavailable")
      const data = catalog.parse(await response.json())
      for (const h of data.computers) {
        if (h.status !== "available") partial = true
        for (const w of h.workspaces)
          targets.push({
            hostId: h.hostId,
            machine: h.hostName,
            workspaceId: w.workspaceId,
            name: w.workspaceName,
            description: w.description,
            unavailable: !h.online || data.textDelivery !== 1,
          })
      }
      // A membership grants discovery, not permission to delegate.
      for (const w of data.sharedWorkspaces)
        targets.push({
          hostId: w.hostId,
          machine: w.hostName,
          workspaceId: w.workspaceId,
          name: w.workspaceName,
          description: w.description,
          shared: true,
          unavailable: !w.online || data.textDelivery !== 1 || w.teamAt !== 1,
        })
    }
    for (const t of targets) {
      if (targets.some((v) => v !== t && t.machine === v.machine && t.name === v.name))
        t.disambiguator = targetKey(t)
    }
    const recent = this.events.db
      .query<{ destination: string }, []>(
        "SELECT destination FROM delegation_turn WHERE task IS NOT NULL GROUP BY destination ORDER BY MAX(rowid) DESC LIMIT 20",
      )
      .all()
      .map((row) => row.destination)
      .filter((key) => targets.some((t) => targetKey(t) === key && !t.unavailable))
    return { targets, partial, recent }
  }

  async resolve(parent: string, input: { hostId?: string; workspaceId: string }, valid: () => boolean, selected?: {shared:boolean}) {
    const { targets } = await this.targets(!!input.hostId, valid)
    const matches = targets.filter((t) => targetKey(t) === targetKey(input))
    const target = matches[0]
    if (
      !valid() ||
      !target ||
      matches.length !== 1 ||
      target.unavailable ||
      (!target.hostId && this.store.requireChat(parent).projectId === target.workspaceId)
    )
      throw Error("Workspace unavailable")
    if (selected) selected.shared = !!target.shared
    return [target.machine, target.name, target.disambiguator].filter(Boolean).join(" · ")
  }
  proposal(chat: string) {
    const item = this.pending.get(chat)
    return item?.valid() ? item.view : null
  }
  answer(chat: string, id: string, allow: boolean) {
    const item = this.pending.get(chat)
    if (!item || item.view.id !== id || !item.valid()) throw Error("Confirmation expired")
    item.settle(allow)
  }
  async confirm(chat: string, label: string, text: string, scope: string, valid: () => boolean) {
    if (this.proposal(chat)) throw Error("Confirmation already pending")
    this.pending.get(chat)?.settle(false)
    const id = randomUUID()
    const allowed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => settle(false), 45000)
      const settle = (allow: boolean) => {
        clearTimeout(timer)
        if (this.pending.get(chat)?.view.id === id) this.pending.delete(chat)
        resolve(allow)
      }
      this.pending.set(chat, { view: { id, label, text, scope }, valid, settle })
    })
    if (!allowed || !valid()) throw Error("Workspace dispatch not confirmed")
  }
}
