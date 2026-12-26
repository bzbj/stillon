import { retiredAccess } from "./workspace-retirement"
import type { Database } from "bun:sqlite"

// Membership IDs change on re-invitation. Keep consent off the relay.
export function teamAt(db: Database) {
  db.exec("CREATE TABLE IF NOT EXISTS team_at(host TEXT, workspace TEXT, member TEXT, PRIMARY KEY(host,workspace,member))")
  const retired = retiredAccess(db)
  // A fresh epoch invalidates sessions even after a quick disable/enable or restart.
  // The separate table preserves older clients' three-column INSERT on downgrade.
  db.exec(`CREATE TABLE IF NOT EXISTS team_at_epoch(
    host TEXT, workspace TEXT, member TEXT, epoch TEXT NOT NULL, PRIMARY KEY(host,workspace,member));
    CREATE TRIGGER IF NOT EXISTS team_at_reset AFTER DELETE ON team_at BEGIN
      DELETE FROM team_at_epoch WHERE host=OLD.host AND workspace=OLD.workspace AND member=OLD.member;
    END`)
  return {
    epoch(host: string, workspace: string, member: string) {
      if (!this.allows(host, workspace, member)) return
      const row = db.query<{epoch:string}, [string,string,string]>(
        "SELECT epoch FROM team_at_epoch WHERE host=? AND workspace=? AND member=?").get(host,workspace,member)
      if (row) return row.epoch
      const epoch = crypto.randomUUID()
      db.query("INSERT INTO team_at_epoch VALUES(?,?,?,?)").run(host,workspace,member,epoch)
      return epoch
    },
    allows(host: string, workspace: string, member: string) {
      return !!db.query("SELECT 1 FROM team_at WHERE host=? AND workspace=? AND member=?").get(host,workspace,member)
    },
    set(host: string, workspace: string, member: string, enabled: boolean) {
      if (enabled) {
        db.query("INSERT OR IGNORE INTO team_at VALUES(?,?,?)").run(host,workspace,member)
        return
      }
      db.transaction(() => {
        const epoch = this.epoch(host, workspace, member)
        if (epoch) retired.queue(host, "consent", epoch)
        db.query("DELETE FROM team_at WHERE host=? AND workspace=? AND member=?").run(host,workspace,member)
      })()
    }
  }
}
