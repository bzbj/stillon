import { chmodSync, existsSync } from "node:fs"
import path from "node:path"
import { Database } from "bun:sqlite"
import { z } from "zod"
import { WORKSPACE_FILE_COUNT, WORKSPACE_FILE_LIMIT } from "../shared/workspace-target"
import type { AgentCoordinator } from "./agent"
import type { EventStore } from "./event-store"
import type { WorkspaceEvents } from "./workspace-events"
import { readResultFiles } from "./workspace-files"
import { manifest } from "./workspace-packet"

const input = z.object({
  paths: z.array(z.string().min(1).max(4096)).min(1).max(WORKSPACE_FILE_COUNT),
}).strict()
export const resultTool = {
  name: "publish_results",
  description: "Offer the requested local files to the original task. Use workspace-relative paths once, up to 50 files totaling 10 MiB. This does not confirm receipt.",
  inputSchema: z.toJSONSchema(input),
}
const ttl = 24 * 3600_000

// The executor owns the bytes. A task can publish one immutable batch, never
// choose a recipient or use this operation to issue a second delegation.
export class TaskResults {
  private db?: Database
  private timer?: ReturnType<typeof setTimeout>
  private closed = false
  private file: string
  constructor(private store: EventStore, private events: WorkspaceEvents, private agent: AgentCoordinator) {
    this.file = path.join(store.dataDir, "task-results.sqlite")
    if (existsSync(this.file)) this.open()
  }

  private open() {
    if (this.closed) throw Error("RESULT_UNAVAILABLE")
    if (this.db) return this.db
    const db = new Database(this.file, { create: true, strict: true })
    chmodSync(this.file, 0o600)
    db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS batch(
        workspace TEXT, chat TEXT, run TEXT, scope TEXT, expires INTEGER, files TEXT, bytes BLOB,
        PRIMARY KEY(workspace,chat,run))`)
    this.db = db
    this.clean()
    return db
  }

  private clean() {
    clearTimeout(this.timer)
    const db = this.db!
    db.query("DELETE FROM batch WHERE expires<=?").run(Date.now())
    const next = db.query<{due:number|null},[]>("SELECT min(expires) due FROM batch").get()?.due
    if (next) {
      this.timer = setTimeout(() => this.clean(), Math.max(100, next - Date.now()))
      this.timer.unref()
    }
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    this.db?.close()
  }

  private context(chat:string) {
    const context = this.agent.workspaceContext(chat)
    if (context && "chain" in context && context.resultGrant) return context
  }
  available(chat:string) {
    return !!this.context(chat)
  }
  async publish(chat:string, raw:unknown) {
    const context = this.context(chat)
    const run = this.agent.getActiveRunId(chat)
    const target = this.store.getChat(chat)
    const project = target && this.store.getProject(target.projectId)
    if (!context?.resultGrant || !project || !run || target?.archivedAt) throw Error("RESULT_NOT_REQUESTED")
    const {paths} = input.parse(raw)
    const {files,bytes} = await readResultFiles(project,paths)
    const current = this.store.getChat(chat)
    if (this.context(chat)!==context || this.agent.getActiveRunId(chat)!==run ||
        current?.projectId!==project.id || current.archivedAt || this.store.getProject(project.id)?.localPath!==project.localPath)
      throw Error("RESULT_TASK_ENDED")
    const db = this.open()
    const scope = context.resultGrant
    const encoded = JSON.stringify(manifest.parse(files))
    db.transaction(() => {
      const previous = db.query<{files:string;scope:string},string[]>(
        "SELECT files,scope FROM batch WHERE workspace=? AND chat=? AND run=?").get(project.id,chat,run)
      if (previous) {
        if (previous.scope!==scope || previous.files!==encoded) throw Error("RESULT_ALREADY_PUBLISHED")
        return
      }
      const used = db.query<{n:number;total:number},[]>(
        "SELECT count(*) n,coalesce(sum(length(bytes)),0) total FROM batch").get()!
      if (used.n>=256 || used.total+bytes.length>10*WORKSPACE_FILE_LIMIT) throw Error("RESULT_STORAGE_FULL")
      db.query("INSERT INTO batch VALUES(?,?,?,?,?,?,?)").run(project.id,chat,run,scope,Date.now()+ttl,encoded,bytes)
    }).immediate()
    this.clean()
    return { offered: files.map(f=>f.name) }
  }

  // Only signed, authorized task traffic or the local task resolver can bind a request
  // to the executor's chat/run. A file identifier is an index in that batch.
  read(workspace:string, chat:string, run:string, scope:string, index?:number) {
    const deny = () => new Response(null,{status:404})
    const target = this.store.getChat(chat)
    if (!this.db || !target || target.archivedAt || target.projectId!==workspace || !this.store.getProject(workspace))
      return deny()
    const progress = this.events.progress(workspace,chat,run,this.store.getQueuedMessages(chat).map(m=>m.id))
    if (progress.takenOver || progress.last?.type!=="run.completed") return deny()
    const args = [workspace,chat,run,scope,Date.now()] as const
    const where = " FROM batch WHERE workspace=? AND chat=? AND run=? AND scope=? AND expires>?"
    const row = this.db.query<{files:string},[string,string,string,string,number]>("SELECT files"+where).get(...args)
    if (!row) return deny()
    const headers = new Headers({"cache-control":"no-store"})
    if (index===undefined) return Response.json(JSON.parse(row.files),{headers})
    const files = manifest.parse(JSON.parse(row.files))
    const item = files[index]
    if (!Number.isSafeInteger(index) || !item) return deny()
    const offset = files.slice(0,index).reduce((sum,f)=>sum+f.size,0)
    const part = this.db.query<{content:Uint8Array},[number,number,string,string,string,string,number]>(
      "SELECT substr(bytes,?,?) content"+where).get(offset+1,item.size,...args)
    if (!part) return deny()
    headers.set("content-disposition","attachment; filename=result")
    headers.set("content-type","application/octet-stream")
    headers.set("x-stillon-file-size",String(item.size))
    return new Response(new Uint8Array(part.content ?? []),{headers})
  }
}
