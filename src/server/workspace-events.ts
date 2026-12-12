import { Database } from "bun:sqlite"
import path from "node:path"
import type { TranscriptEntry } from "../shared/types"

// Only routing metadata enters the notification feed. Content stays in the transcript.
export class WorkspaceEvents {
  private db: Database
  constructor(dataDir: string) {
    this.db = new Database(path.join(dataDir,"workspace-events.sqlite"),{create:true})
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS event(seq INTEGER PRIMARY KEY AUTOINCREMENT,workspace TEXT NOT NULL,
        chat TEXT NOT NULL,message TEXT NOT NULL,type TEXT NOT NULL,time INTEGER NOT NULL,UNIQUE(chat,message,type));
      CREATE INDEX IF NOT EXISTS workspace_event_cursor ON event(workspace,seq)`)
    if (!this.db.query<{name:string},[]>("PRAGMA table_info(event)").all().some(column=>column.name==="runId")) {
      this.db.exec("ALTER TABLE event ADD COLUMN runId TEXT")
    }
  }

  reserveTask(caller:string,id:string,request:string,workspace:string,fingerprint:string) {
    this.db.exec("CREATE TABLE IF NOT EXISTS local_task(id TEXT PRIMARY KEY, caller TEXT, request TEXT, workspace TEXT, fingerprint TEXT, chat TEXT, run TEXT, UNIQUE(caller,request))")
    this.db.query("INSERT OR IGNORE INTO local_task VALUES(?,?,?,?,?,NULL,NULL)").run(id,caller,request,workspace,fingerprint)
    return this.db.query<{id:string;fingerprint:string;run:string|null},[string,string]>(
      "SELECT id,fingerprint,run FROM local_task WHERE caller=? AND request=?").get(caller,request)!
  }

  releaseUnstartedTask(id:string) {
    this.db.query("DELETE FROM local_task WHERE id=? AND run IS NULL").run(id)
  }

  acceptTask(id:string,chat:string,run:string) {
    this.db.query("UPDATE local_task SET chat=?,run=? WHERE id=?").run(chat,run,id)
  }

  taskResult(caller:string,id:string) {
    if (!this.db.query("SELECT 1 FROM sqlite_master WHERE name='local_task'").get()) return null
    const task=this.db.query<{workspace:string;chat:string;run:string},[string,string]>(
      "SELECT workspace,chat,run FROM local_task WHERE caller=? AND id=? AND run IS NOT NULL").get(caller,id)
    if (!task) return null
    const latest=(condition:string)=>this.db.query<{message:string;type:string},[string,string,string]>(
      "SELECT message,type FROM event WHERE workspace=? AND chat=? AND runId=? AND "+condition+" ORDER BY seq DESC LIMIT 1")
      .get(task.workspace,task.chat,task.run)
    return {...task,last:latest("type!='message.received'"),answer:latest("type='message.created'")?.message}
  }

  record(workspace: string,chat: string,entry: TranscriptEntry, runId:string|null) {
    if (entry.hidden) return
    let type: string
    if (entry.kind === "assistant_text") type = entry.asyncQuestion ? "input.required" : "message.created"
    else if (entry.kind === "tool_call" && entry.tool.toolKind === "ask_user_question") type = "input.required"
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
