import type { Database } from "bun:sqlite"
import { COLLABORATION_MS, type RetiredAccess, type AccessUpdate } from "../shared/workspace-target"

// Disconnect works even offline. Only outstanding changes ride existing heartbeats.
// Device scoping prevents a later binding from receiving the old account's IDs.
export function retiredAccess(db: Database, inboxChanged?: (chat: string) => void) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_retired(
    device TEXT, kind TEXT, id TEXT, expires INTEGER NOT NULL, PRIMARY KEY(device,kind,id))`)
  return {
    queue(device: string, kind: RetiredAccess["kind"], id: string) {
      db.query("INSERT OR IGNORE INTO workspace_retired VALUES(?,?,?,?)")
        .run(device, kind, id, Date.now() + COLLABORATION_MS)
    },
    pending(device: string) {
      return db.query<RetiredAccess, [string]>(
        "SELECT kind,id FROM workspace_retired WHERE device=? ORDER BY rowid LIMIT 32"
      ).all(device)
    },
    receive(device: string, sent: RetiredAccess[], { acknowledged, revoked }: AccessUpdate) {
      const changed = new Set<string>()
      db.transaction(() => {
        if (acknowledged) {
          for (const { kind, id } of sent)
            db.query("DELETE FROM workspace_retired WHERE device=? AND kind=? AND id=?").run(device, kind, id)
        }
        for (const id of revoked) {
          const rows = db.query<{parent: string}, [string,string]>(
            "UPDATE workspace_grant SET source=NULL,description=NULL,expires=0 WHERE device=? AND request=? AND expires IS NOT 0 RETURNING parent"
          ).all(device, id)
          for (const row of rows) changed.add(row.parent)
          this.queue(device, "session", id)
        }
      })()
      for (const chat of changed) inboxChanged?.(chat)
    },
  }
}
