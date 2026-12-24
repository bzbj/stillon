import type { Database } from "bun:sqlite"

// Membership IDs change on re-invitation. Keep consent off the relay.
export function teamAt(db: Database) {
  db.exec("CREATE TABLE IF NOT EXISTS team_at(host TEXT, workspace TEXT, member TEXT, PRIMARY KEY(host,workspace,member))")
  return {
    allows(host: string, workspace: string, member: string) {
      return !!db.query("SELECT 1 FROM team_at WHERE host=? AND workspace=? AND member=?").get(host,workspace,member)
    },
    set(host: string, workspace: string, member: string, enabled: boolean) {
      db.query(enabled ? "INSERT OR IGNORE INTO team_at VALUES(?,?,?)" :
        "DELETE FROM team_at WHERE host=? AND workspace=? AND member=?").run(host,workspace,member)
    }
  }
}
