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
