import type { WorkspaceActivity } from "../shared/task-followup"
import type { HistoryQuery, HistoryRow } from "./task-history"
import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite"
import path from "node:path"
import type { TranscriptEntry } from "../shared/types"

// Bun caches only the first 20 queries. Own the fixed set of journal statements
// so closing the journal releases its files even before garbage collection.
class JournalDatabase extends Database {
  private statements = new Map<string, Statement>()

  override query<T, P extends SQLQueryBindings | SQLQueryBindings[]>(sql: string) {
    let statement = this.statements.get(sql)
    if (!statement) {
      statement = this.prepare(sql)
      this.statements.set(sql, statement)
    }
    return statement as Statement<T, P extends any[] ? P : [P]>
  }

  override close() {
    for (const statement of this.statements.values()) statement.finalize()
    this.statements.clear()
    super.close(true)
  }
}

// Only routing metadata enters the notification feed. Content stays in the transcript.
export class WorkspaceEvents {
  readonly db: Database
  constructor(dataDir: string, readonly inboxChanged: (chat: string) => void = () => {}) {
    this.db = new JournalDatabase(path.join(dataDir,"workspace-events.sqlite"),{create:true})
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS event(seq INTEGER PRIMARY KEY AUTOINCREMENT,workspace TEXT NOT NULL,
        chat TEXT NOT NULL,message TEXT NOT NULL,type TEXT NOT NULL,time INTEGER NOT NULL,UNIQUE(chat,message,type));
      CREATE INDEX IF NOT EXISTS workspace_event_cursor ON event(workspace,seq)`)
    if (!this.db.query<{name:string},[]>("PRAGMA table_info(event)").all().some(column=>column.name==="runId")) {
      this.db.exec("ALTER TABLE event ADD COLUMN runId TEXT")
    }
    this.db.exec(`CREATE INDEX IF NOT EXISTS event_run ON event(chat,runId,seq);
      CREATE TABLE IF NOT EXISTS local_task(id TEXT PRIMARY KEY, caller TEXT, request TEXT, workspace TEXT, fingerprint TEXT, chat TEXT, run TEXT, UNIQUE(caller,request));
      CREATE TABLE IF NOT EXISTS local_verified_task(task TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS local_task_history ON local_task(caller,workspace,chat);
      CREATE TABLE IF NOT EXISTS delegation_turn(
        parent TEXT NOT NULL, destination TEXT NOT NULL, request TEXT NOT NULL,
        mode TEXT NOT NULL, prior TEXT, task TEXT, url TEXT, label TEXT NOT NULL,
        PRIMARY KEY(parent,request));
      CREATE TABLE IF NOT EXISTS workspace_activity(
        parent TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, label TEXT NOT NULL, summary TEXT NOT NULL,
        PRIMARY KEY(parent,id));
      CREATE INDEX IF NOT EXISTS activity_recent ON workspace_activity(parent,at DESC);
      CREATE INDEX IF NOT EXISTS delegation_destination ON delegation_turn(parent,destination);
      CREATE INDEX IF NOT EXISTS local_task_chat_run ON local_task(chat,run);
      CREATE TABLE IF NOT EXISTS task_takeover(chat TEXT,run TEXT,PRIMARY KEY(chat,run));
      CREATE TABLE IF NOT EXISTS detached_task(parent TEXT,task TEXT,PRIMARY KEY(parent,task));
      CREATE TABLE IF NOT EXISTS incoming_remote(chat TEXT,run TEXT,PRIMARY KEY(chat,run));
      CREATE TABLE IF NOT EXISTS task_continuation(
        chat TEXT NOT NULL, run TEXT NOT NULL, pending TEXT NOT NULL, nextRun TEXT,
        PRIMARY KEY(chat,run))`)
  }

  // Owner-only, bounded local history. Never put file contents or tool arguments in notifications.
  recordActivity(parent: string, label: string, summary: string, id: string = crypto.randomUUID()) {
    this.db.query(`INSERT INTO workspace_activity(parent,id,at,label,summary) VALUES(?,?,?,?,?)
      ON CONFLICT(parent,id) DO UPDATE SET summary=excluded.summary`).run(parent,id,Date.now(),label,summary)
    this.db.query(`DELETE FROM workspace_activity WHERE parent=? AND rowid IN
      (SELECT rowid FROM workspace_activity WHERE parent=? ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 100)`).run(parent,parent)
    this.inboxChanged(parent)
  }

  activity(parent: string) {
    return this.db.query<WorkspaceActivity,[string]>(`
      SELECT id,at,label,summary FROM workspace_activity a WHERE parent=?
        AND NOT EXISTS (SELECT 1 FROM delegation_turn d WHERE d.parent=a.parent AND d.request=a.id AND d.task IS NOT NULL)
      ORDER BY at,rowid`).all(parent)
  }

  // Store only the boundary. Never include the new user's message in a task receipt.
  takeOver(chat: string, run: string) {
    this.db.query("INSERT OR IGNORE INTO task_takeover(chat,run) VALUES(?,?)").run(chat,run)
  }

  takenOver(chat: string, run: string) {
    return !!this.db.query("SELECT 1 FROM task_takeover WHERE chat=? AND run=?").get(chat,run)
  }

  origins(chat: string) {
    return this.db.query<{message:string; parent:string|null},[string]>(`
      SELECT e.message, substr(t.caller,6) AS parent FROM event e
      LEFT JOIN local_task t ON t.chat=e.chat AND t.run=e.runId AND t.caller LIKE 'chat:%'
      LEFT JOIN incoming_remote r ON r.chat=e.chat AND r.run=e.runId
      WHERE e.chat=? AND e.type='message.received' AND (t.id IS NOT NULL OR r.run IS NOT NULL)
      ORDER BY e.seq DESC LIMIT 100`).all(chat)
  }

  // Only a structured answer can extend the original task.
  followQueue(chat: string, run: string, pending: string[]) {
    if (!pending.length) return
    this.db.query("INSERT OR IGNORE INTO task_continuation(chat,run,pending) VALUES(?,?,?)")
      .run(chat, run, JSON.stringify(pending))
  }

  startQueuedTurn(chat: string, queuedId: string, run: string) {
    this.db.query(`UPDATE task_continuation SET nextRun=?
      WHERE chat=? AND nextRun IS NULL AND EXISTS
      (SELECT 1 FROM json_each(pending) WHERE value=?)`).run(run, chat, queuedId)
  }

  // Freeze the chosen predecessor before sending. A retry must never attach to a later turn.
  planDelegation(parent:string, destination:string, request:string, mode:string, label:string) {
    const saved = this.db.query<{destination:string; mode:string; prior:string|null},[string,string]>(
      "SELECT destination,mode,prior FROM delegation_turn WHERE parent=? AND request=?").get(parent,request)
    if (saved) {
      if (saved.destination !== destination || saved.mode !== mode) throw new Error("TASK_REQUEST_CONFLICT")
      return saved.prior
    }
    const latest = this.db.query<{task:string},[string,string]>(
      "SELECT task FROM delegation_turn WHERE parent=? AND destination=? AND task IS NOT NULL ORDER BY rowid DESC LIMIT 1"
    ).get(parent,destination)
    let prior = mode === "new" || mode.startsWith("chat:") ? null : mode === "auto" ? latest?.task ?? null : mode
    if (prior && this.db.query("SELECT 1 FROM detached_task WHERE parent=? AND task=?").get(parent,prior)) {
      if (mode !== "auto") throw Error("The user took over this conversation")
      prior = null
    }
    this.db.query("INSERT INTO delegation_turn(parent,destination,request,mode,prior,label) VALUES(?,?,?,?,?,?)")
      .run(parent,destination,request,mode,prior,prior
        ? this.db.query<{label:string},[string,string]>("SELECT label FROM delegation_turn WHERE parent=? AND task=?").get(parent,prior)?.label ?? label
        : label)
    return prior
  }

  recordDelegation(parent:string, request:string, task:string, url:string|null) {
    this.db.query("UPDATE delegation_turn SET task=?,url=COALESCE(?,url) WHERE parent=? AND request=?")
      .run(task,url,parent,request)
    this.db.query("DELETE FROM workspace_activity WHERE parent=? AND id=?").run(parent,request)
  }

  linkDelegation(parent:string, task:string, url:string) {
    const result = this.db.query("UPDATE delegation_turn SET url=? WHERE parent=? AND task=? AND url IS NULL")
      .run(url,parent,task)
    if (result.changes) this.inboxChanged(parent)
  }

  delegationLinks(parent:string) {
    return this.db.query<{url:string;label:string;task:string;destination:string;turns:number},[string]>(
      `SELECT url,label,task,destination,count(*) AS turns,max(rowid) AS latest FROM delegation_turn
       WHERE parent=? AND url IS NOT NULL GROUP BY url ORDER BY latest DESC`).all(parent)
  }

  history(caller: string, {workspaceId, before, limit}: HistoryQuery) {
    return this.db.query<HistoryRow, [string,string,string|null,number]>(`
      WITH scoped AS (
        SELECT rowid AS seq,id,chat,run FROM local_task
        WHERE caller=?1 AND workspace=?2 AND run IS NOT NULL AND chat IS NOT NULL
      ), latest AS (
        SELECT chat, MAX(seq) AS seq, COUNT(*) AS turns FROM scoped GROUP BY chat
      )
      SELECT id,scoped.chat,run,turns FROM latest JOIN scoped USING(seq)
      WHERE ?3 IS NULL OR seq < (SELECT seq FROM scoped WHERE id=?3)
      ORDER BY seq DESC LIMIT ?4`).all(caller, workspaceId, before ?? null, limit + 1)
  }

  reserveTask(caller:string,id:string,request:string,workspace:string,fingerprint:string) {
    this.db.query("INSERT OR IGNORE INTO local_task VALUES(?,?,?,?,?,NULL,NULL)").run(id,caller,request,workspace,fingerprint)
    return this.db.query<{id:string;fingerprint:string;run:string|null},[string,string]>(
      "SELECT id,fingerprint,run FROM local_task WHERE caller=? AND request=?").get(caller,request)!
  }

  releaseUnstartedTask(id:string) {
    this.db.query("DELETE FROM local_task WHERE id=? AND run IS NULL").run(id)
  }

  acceptTask(id:string,chat:string,run:string,verified=false) {
    // Keep local_task's original column order for clients using positional
    // INSERTs. Old tasks have no read-back proof even after an upgrade.
    this.db.transaction(()=>{
      this.db.query("UPDATE local_task SET chat=?,run=? WHERE id=?").run(chat,run,id)
      if (verified) this.db.query("INSERT OR IGNORE INTO local_verified_task(task) VALUES(?)").run(id)
    })()
  }

  filesVerified(id:string) {
    return !!this.db.query("SELECT 1 FROM local_verified_task WHERE task=?").get(id)
  }

  taskResult(caller:string,id:string, pending: (chat:string)=>string[]) {
    if (!this.db.query("SELECT 1 FROM sqlite_master WHERE name='local_task'").get()) return null
    const task=this.db.query<{workspace:string;chat:string;run:string},[string,string]>(
      "SELECT workspace,chat,run FROM local_task WHERE caller=? AND id=? AND run IS NOT NULL").get(caller,id)
    if (!task) return null
    return { ...task, ...this.progress(task.workspace,task.chat,task.run,pending(task.chat)) }
  }

  // The answer to a non-blocking question can be queued after the original run ended.
  followAnswer(chat:string, question:string, queuedId:string) {
    const row = this.db.query<{runId:string},[string,string]>(
      "SELECT runId FROM event WHERE chat=? AND message=? AND type='input.required'").get(chat,question)
    if (!row?.runId) return
    const run = this.chain(chat,row.runId).at(-1)!
    this.followQueue(chat,run,[queuedId])
    this.db.query("UPDATE task_continuation SET pending=json_insert(pending,'$[#]',?) WHERE chat=? AND run=? AND nextRun IS NULL AND NOT EXISTS(SELECT 1 FROM json_each(pending) WHERE value=?)")
      .run(queuedId,chat,run,queuedId)
  }

  chain(chat:string, root:string) {
    const chain = [root]
    const next = this.db.query<{nextRun:string|null},[string,string]>("SELECT nextRun FROM task_continuation WHERE chat=? AND run=?")
    for (;;) {
      const run = next.get(chat,chain.at(-1)!)?.nextRun
      if (!run || chain.includes(run)) return chain
      chain.push(run)
    }
  }

  progress(workspace: string, chat: string, run: string, pending: string[]) {
    const continuation = this.db.query<{nextRun:string|null;pending:string},[string,string]>(
      "SELECT nextRun,pending FROM task_continuation WHERE chat=? AND run=?")
    for (;;) {
      if (this.takenOver(chat,run))
        return {last:{type:"run.cancelled",message:""},answer:null,takenOver:true as const}
      const link = continuation.get(chat, run)
      if (!link) break
      if (!link.nextRun) {
        const queued = new Set<string>(JSON.parse(link.pending))
        if (pending.some(id => queued.has(id))) return {last:null, answer:null}
        break
      }
      run = link.nextRun
    }
    const latest = (condition:string) => this.db.query<{message:string;type:string},[string,string,string]>(
      "SELECT message,type FROM event WHERE workspace=? AND chat=? AND runId=? AND "+condition+" ORDER BY seq DESC LIMIT 1")
      .get(workspace,chat,run)
    return {last:latest("type!='message.received'"), answer:latest("type='message.created'")?.message ?? null}
  }

  record(workspace: string,chat: string,entry: TranscriptEntry, runId:string|null) {
    if (entry.hidden) return
    let type: string
    if (entry.kind === "assistant_text") type = entry.asyncQuestion ? "input.required" : "message.created"
    else if (entry.kind === "interrupted") type = "run.cancelled"
    else if (entry.kind === "result") type = "run." + ({success:"completed",error:"failed",cancelled:"cancelled"} as const)[entry.subtype]
    else if (entry.kind === "user_prompt") type = "message.received"
    else return
    this.db.query("INSERT OR IGNORE INTO event(workspace,chat,message,type,time,runId) VALUES (?,?,?,?,?,?)")
      .run(workspace,chat,entry._id,type,entry.createdAt,runId)
  }

  page(workspace: string, after: number | null) {
    if (after === null) {
      const row = this.db.query<{cursor:number},[string]>("SELECT coalesce(max(seq),0) AS cursor FROM event WHERE workspace=?").get(workspace)!
      return {cursor:row.cursor,events:[]}
    }
    const events = this.db.query<{seq:number;chat:string;message:string;type:string;time:number},[string,number]>(
      "SELECT seq,chat,message,type,time,runId FROM event WHERE workspace=? AND seq>? ORDER BY seq LIMIT 100").all(workspace,after)
    return {cursor:events.at(-1)?.seq ?? after,events}
  }

  close() { this.db.close() }
}
