import { z } from "zod"
import { randomUUID } from "node:crypto"
import { workspaceDescription } from "../shared/workspace-description"
import { retiredAccess } from "./workspace-retirement"
import { COLLABORATION_MS, RECENT_WORKSPACE_LIMIT, type WorkspaceGrant, targetKey, type WorkspaceTarget, type WorkspaceProposal, type WorkspaceConnection } from "../shared/workspace-target"
import type { EventStore } from "./event-store"
import type { WorkspaceEvents } from "./workspace-events"
import { catalogEntry, workspaceCatalog } from "./workspace-description"
import { workspace } from "./conversation-api"

export const scopeKey = z.string().regex(/^[a-f0-9]{64}$/)
// Capability versions can advance independently. Unknown versions only
// disable that capability. Resource identities and scopes remain strict.
const v1 = z.literal(1).optional().catch(undefined)
const entry = z.object({
  collaboration: scopeKey.optional(),
  taskUploads: v1,
  duplicate: z.literal(true).optional().catch(undefined),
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
  textDelivery: v1,
  computers: z.array(machine.extend({ workspaces: z.array(entry), status: z.string() })),
  sharedWorkspaces: z.array(machine.merge(entry).extend({teamAt: v1, teamDelivery: v1})),
})
const identity = {
  workspaceId: workspace,
  hostId: machine.shape.hostId.optional(),
  requestId: z.string().uuid(),
}
const label = z.string().min(1).max(1024)
export const pickWorkspace = z.object({
  ...identity, label, select: z.literal(true),
  collaboration: z.union([z.literal("local"), scopeKey]).optional(),
}).strict()

// Keep the original message shape and field order for legacy retry fingerprints.
export const selection = z.object({
  ...identity, text: z.string().trim().min(1).max(12000), label,
}).strict()

type Row = {
  target: string; label: string; request: string; description: string | null
  browse: number | null; scope: string | null; expires: number | null; device: string | null
}
export type TargetInfo = {shared: boolean; taskUploads?:boolean; teamDelivery?: boolean; description?: string; collaboration?: string}
type Proposal = { view: WorkspaceProposal; valid: () => boolean; settle: (allow: boolean) => void }

// Display only. A selection always resolves the identity and scope again.
function displayLabel(row: Pick<Row, "target" | "label">) {
  const [machine, ...parts] = row.label.split(" · ")
  const key = row.target.replace(/^team:/, "")
  const disambiguator = parts.length > 1 && parts.at(-1) === key ? parts.pop() : undefined
  return { machine: machine!, name: parts.join(" · "), disambiguator }
}

export class WorkspaceSelection {
  readonly retired: ReturnType<typeof retiredAccess>
  private pending = new Map<string, Proposal>()
  constructor(
    private store: EventStore,
    private events: WorkspaceEvents,
    private remote: (payload: Record<string, unknown>, valid: () => boolean) => Promise<Response>,
    private device: () => string | undefined = () => undefined,
  ) {
    events.db.exec(`CREATE TABLE IF NOT EXISTS workspace_grant(
      parent TEXT, source TEXT, request TEXT, fingerprint TEXT, target TEXT, label TEXT,
      PRIMARY KEY(parent, request))`)
    const db = events.db
    const columns = db.query<{name:string},[]>("PRAGMA table_info(workspace_grant)").all()
    for (const name of ["description","scope","expires","device"]) {
      if (!columns.some(c => c.name === name))
        db.exec(`ALTER TABLE workspace_grant ADD COLUMN ${name} ${name === "expires" ? "INTEGER" : "TEXT"}`)
    }
    if (!columns.some(c => c.name === "browse")) db.exec("ALTER TABLE workspace_grant ADD COLUMN browse INTEGER")
    db.exec(`CREATE TABLE IF NOT EXISTS workspace_file_turn(
      parent TEXT,request TEXT,fingerprint TEXT,PRIMARY KEY(parent,request));
      CREATE INDEX IF NOT EXISTS active_workspace_scope ON workspace_grant(scope) WHERE source IS NOT NULL;
      CREATE INDEX IF NOT EXISTS active_workspace_device ON workspace_grant(device,request) WHERE source IS NOT NULL`)
    this.retired = retiredAccess(db, events.inboxChanged)
    db.query("DELETE FROM workspace_retired WHERE expires<=?").run(Date.now())
  }

  private current(chat: string) {
    const source = this.store.requireChat(chat)
    if (source.archivedAt) return
    const row = this.events.db.query<Row,[string,string]>(
      "SELECT target,label,request,description,scope,expires,device,browse FROM workspace_grant WHERE parent=? AND source=? ORDER BY rowid DESC LIMIT 1"
    ).get(chat,source.projectId)
    if (!row) return
    if ((row.expires !== null && row.expires <= Date.now()) || (row.device && this.device() !== row.device)) {
      this.retire(chat)
      return
    }
    if (row.target.startsWith(":")) {
      const project = this.store.getProject(row.target.slice(1))
      if (!project) return
      row.description = project.description ?? null
    }
    return row
  }

  activeRequest(chat: string) {
    return this.current(chat)?.request
  }

  connection(chat: string): WorkspaceConnection | undefined {
    const row = this.current(chat)
    if (!row) return
    return { requestId: row.request, ...(row.expires ? {authorizedUntil:row.expires} : {}),
      ...(row.target.startsWith("team:") ? {shared:true} : {}),
      ...(row.description ? {description:row.description} : {}), ...displayLabel(row) }
  }

  disconnect(chat: string, requestId: string) {
    const current = this.current(chat)
    if (!current) return
    if (current.request !== requestId) throw Error("Workspace changed")
    // Retire ALL previous choices. Keep the request fingerprints so a retry
    // cannot re-authorize a disconnected workspace or uncover an older grant.
    this.retire(chat)
    this.pending.get(chat)?.settle(false)
  }

  // Never reveal a previous choice when a newer one expires or is withdrawn.
  retire(chat: string, options: {only?: string; except?: string} = {}) {
    const {only, except} = options
    const db = this.events.db
    db.transaction(() => {
      for (const row of db.query<Pick<Row,"device"|"request">,[string]>(
        "SELECT device,request FROM workspace_grant WHERE parent=? AND source IS NOT NULL"
      ).all(chat)) {
        if ((only && only !== row.request) || row.request === except) continue
        if (row.device) this.retired.queue(row.device, "session", row.request)
        db.query("UPDATE workspace_grant SET source=NULL,description=NULL WHERE parent=? AND request=?").run(chat,row.request)
      }
    })()
    // A successful selection also comes through here, keeping only the new grant.
    this.events.inboxChanged(chat)
  }

  session(chat: string) {
    const row = this.current(chat)
    if (row?.scope && row.expires) return {request:row.request,scope:row.scope}
  }

  renew(chat: string, request: string, until: number) {
    const now = Date.now()
    if (!Number.isSafeInteger(until) || until <= now) return
    this.events.db.query(`UPDATE workspace_grant SET expires=MAX(expires,?)
      WHERE parent=? AND request=? AND source IS NOT NULL AND expires>?`)
      .run(Math.min(until,now+COLLABORATION_MS),chat,request,now)
  }

  grant(chat: string): WorkspaceGrant | undefined {
    const row = this.current(chat)
    if (!row) return
    const shared = row.target.startsWith("team:")
    const [hostId,workspaceId] = (shared ? row.target.slice(5) : row.target).split(":")
    return {...(shared ? {shared:true} : {}),workspaceId:workspaceId!, ...(hostId ? {hostId} : {}), label:row.label,
      ...(row.browse === 1 ? {browse:true} : {}), ...(row.description ? {description:row.description} : {}), ...(row.expires ? {authorizedUntil:row.expires} : {})}
  }

  recent(projectId: string) {
    const targets: WorkspaceTarget[] = []
    const seen = new Set<string>()
    const device = this.device()
    const now = Date.now()
    // Disconnect retires the session but keeps the selection history. Never
    // send a past request ID, description, file or grant to the picker.
    // A partial iteration must release the cursor before the next menu opens.
    using query = this.events.db.prepare<Pick<Row, "target" | "label" | "scope" | "expires" | "device">, [string]>(
      "SELECT target,label,scope,expires,device FROM workspace_grant WHERE target<>? ORDER BY rowid DESC"
    )
    for (const row of query.iterate(":" + projectId)) {
      const shared = row.target.startsWith("team:")
      const key = row.target.replace(/^team:/, "")
      if (seen.has(key)) continue
      seen.add(key)
      if (!row.scope || !row.expires || row.expires <= now) continue
      const [hostId, workspaceId] = key.split(":")
      if (!workspaceId) continue
      if (hostId) {
        if (!device || row.device !== device) continue
        targets.push({ hostId, workspaceId, shared, collaboration: row.scope, ...displayLabel(row) })
      } else {
        const project = this.store.getProject(workspaceId)
        if (!project) continue
        targets.push({ ...displayLabel(row), machine: "This computer", workspaceId,
          name: catalogEntry(project).title, collaboration: "local" })
      }
      if (targets.length === RECENT_WORKSPACE_LIMIT) break
    }
    return { targets }
  }

  async computers(valid: () => boolean) {
    const response = await this.remote({ operation: "computers", chat: "picker" }, valid)
    if (!response.ok) throw Error("Connect unavailable")
    const data = z.object({ computers: z.array(machine.extend({ shared: z.boolean().optional() })) })
      .parse(await response.json())
    if (!valid()) throw Error("Picker closed")
    return data
  }

  async targets(hostId: string | undefined, valid: () => boolean, workspaceId?: string) {
    const targets: WorkspaceTarget[] = []
    let partial = false
    if (hostId === undefined) {
      for (const w of workspaceCatalog(this.store)) {
        targets.push({
          workspaceId: w.id,
          name: w.title,
          description: w.description,
          machine: "This computer",
          collaboration: "local",
        })
      }
    } else {
      machine.shape.hostId.parse(hostId)
      const response = await this.remote({ operation: "catalog", hostId, chat: "picker", ...(workspaceId ? { workspaceId } : {}) }, valid)
      if (!response.ok) throw Error("Connect unavailable")
      const data = catalog.parse(await response.json())
      if (!valid() || [...data.computers, ...data.sharedWorkspaces].some(item => item.hostId !== hostId))
        throw Error("Unexpected computer")
      for (const h of data.computers) {
        if (h.status !== "available") partial = true
        for (const w of h.workspaces)
          targets.push({
            hostId: h.hostId,
            machine: h.hostName,
            collaboration: w.collaboration, taskUploads:w.taskUploads===1,
            workspaceId: w.workspaceId,
            name: w.workspaceName,
            ...(w.duplicate ? {disambiguator:targetKey({hostId:h.hostId,workspaceId:w.workspaceId})} : {}),
            description: w.description,
            unavailable: !h.online || data.textDelivery !== 1,
          })
      }
      // A membership grants discovery, not permission to delegate.
      for (const w of data.sharedWorkspaces)
        targets.push({
          hostId: w.hostId,
          machine: w.hostName,
          collaboration: w.collaboration, taskUploads:w.taskUploads===1,
          workspaceId: w.workspaceId,
          name: w.workspaceName,
          ...(w.duplicate ? {disambiguator:targetKey(w)} : {}),
          description: w.description,
          shared: true,
          teamDelivery: w.teamDelivery === 1,
          unavailable: !w.online || data.textDelivery !== 1 || w.teamAt !== 1,
        })
    }
    for (const t of targets) {
      try { t.description = workspaceDescription(t.description ?? "") || undefined }
      catch { t.description = undefined }
      if (t.hostId && t.collaboration && !t.unavailable && valid()) {
        this.events.db.query(`UPDATE workspace_grant SET description=? WHERE source IS NOT NULL
          AND scope=? AND target=? AND description IS NOT ?`)
          .run(t.description ?? null,t.collaboration,(t.shared ? "team:" : "") + targetKey(t),t.description ?? null)
      }
      if (targets.some((v) => v !== t && t.machine === v.machine && t.name === v.name))
        t.disambiguator = targetKey(t)
    }
    return { targets, partial }
  }

  async resolve(parent: string, input: { hostId?: string; workspaceId: string }, valid: () => boolean, selected?: TargetInfo) {
    const { targets } = await this.targets(input.hostId, valid, input.workspaceId)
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
    if (selected) {
      selected.description = target.description
      selected.collaboration = target.collaboration
      selected.shared = !!target.shared
      selected.teamDelivery = target.teamDelivery
      selected.taskUploads = target.taskUploads
    }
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
        if (this.pending.get(chat)?.view.id === id) {
          this.pending.delete(chat)
          this.events.inboxChanged(chat)
        }
        resolve(allow)
      }
      this.pending.set(chat, { view: { id, label, text, scope }, valid, settle })
      this.events.inboxChanged(chat)
    })
    if (!allowed || !valid()) throw Error("Workspace dispatch not confirmed. Nothing was sent. Stop and wait for the user.")
  }
}
