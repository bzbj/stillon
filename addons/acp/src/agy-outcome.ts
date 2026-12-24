import { Database } from "bun:sqlite"
import { lstatSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

// Native trajectory observations from T3 Code #52124 and #53141. This is a
// private CLI format. Unsupported data must never synthesize a successful turn.
type Outcome = "final" | "network" | "error" | undefined
type Identity = { dev: number; ino: number }

// Walk protobuf wire fields without deserializing tool arguments or chat text.
function field(bytes: Uint8Array, wanted: number) {
  let offset = 0
  function integer() {
    let n = 0
    for (let i = 0; i < 5 && offset < bytes.length; i++) {
      const b = bytes[offset++]!
      n += (b & 127) * 2 ** (7 * i)
      if (b < 128 && n <= 0xffffffff) return n
    }
    throw new Error("Invalid protobuf integer")
  }
  let found: Uint8Array | undefined
  while (offset < bytes.length) {
    const key = integer()
    if (key < 8) throw new Error("Invalid field")
    const match = (key >>> 3) === wanted
    if (match && (found || (key & 7) !== 2)) throw new Error("Unexpected field")
    switch (key & 7) {
      case 0: {
        let count = 0
        while (offset < bytes.length && bytes[offset]! >= 128 && count++ < 9) offset++
        if (offset >= bytes.length || bytes[offset++]! >= 128) throw new Error("Invalid varint")
        break
      }
      case 1: offset += 8; break
      case 2: {
        const length = integer()
        if (match) found = bytes.subarray(offset, offset + length)
        offset += length
        break
      }
      case 5: offset += 4; break
      default: throw new Error("Unsupported wire type")
    }
    if (offset > bytes.length) throw new Error("Truncated field")
  }
  return found
}

function inspect(file: string, expected?: Identity) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const stat = lstatSync(file + suffix, { throwIfNoEntry: false })
    if (!stat) continue
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe session file")
    if (!suffix && expected && (expected.dev !== stat.dev || expected.ino !== stat.ino))
      throw new Error("Replaced session")
  }
  return lstatSync(file, { throwIfNoEntry: false })
}

function read<T>(file: string, query: (db: Database) => T) {
  const db = new Database(file, { readonly: true })
  try {
    db.exec("PRAGMA busy_timeout=50; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON")
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='steps'").get())
      throw new Error("No trajectory")
    return query(db)
  } finally { db.close() }
}

export function watchAgy(sessionId: string, profile = process.env.GEMINI_HOME || path.join(homedir(), ".gemini")) {
  if (!/^[\w-]{1,128}$/.test(sessionId) || !path.isAbsolute(profile)) return
  try {
    const root = realpathSync(profile)
    const directory = path.join(root, "antigravity-acp", "conversations")
    const safe = () => realpathSync(directory) === directory &&
      !lstatSync(path.dirname(directory)).isSymbolicLink() && !lstatSync(directory).isSymbolicLink()
    // Some CLI versions create the conversation directory on first prompt.
    const dirExists = lstatSync(directory, { throwIfNoEntry: false })
    if (dirExists && !safe()) return
    const file = path.join(directory, sessionId + ".db")
    let identity = dirExists ? inspect(file) : undefined
    const start = identity ? read(file, db =>
      db.query<{ idx: number }, []>("SELECT coalesce(max(idx), -1) idx FROM steps").get()!.idx) : -1
    if (!Number.isSafeInteger(start)) return
    return (reply: string): Outcome => {
      try {
        if (!safe()) return
        const current = inspect(file, identity)
        if (!current) return
        identity ??= current
        return read(file, db => {
          // Only attribute a terminal step to a single new user turn. Avoid
          // early completion for subagent work or unrecognized step formats.
          const row = db.query<{ kind: number; status: number; format: number; payload: Uint8Array | null;
            users: number; children: number }, [number]>(`
            SELECT step_type AS kind, status, step_format AS format,
              CASE WHEN step_type=17 THEN substr(step_payload,1,16384)
                   WHEN length(step_payload)<=1048576 THEN step_payload END AS payload,
              (SELECT count(*) FROM steps WHERE idx>?1 AND step_type=14) AS users,
              EXISTS(SELECT 1 FROM steps WHERE idx>?1 AND step_type=127) AS children
            FROM steps WHERE idx>?1 ORDER BY idx DESC LIMIT 1`).get(start)
          if (!row || row.users !== 1) return
          if (row.kind === 17) {
            const detail = row.payload instanceof Uint8Array ? Buffer.from(row.payload).toString() : ""
            return /unexpected EOF|request failed: [^\n]*EOF|stream idle timeout|network issue connecting/i.test(detail)
              ? "network" : "error"
          }
          if (!reply.trim() || row.kind !== 15 || row.status !== 3 || row.format !== 0 ||
            row.children || !(row.payload instanceof Uint8Array)) return
          const planner = field(row.payload, 20)
          if (planner && !field(planner, 7) && Buffer.from(planner).includes(reply.trim())) return "final"
        })
      } catch { return undefined }
    }
  } catch { return undefined }
}

export const agyFailure = (outcome: Outcome) => outcome === "network"
  ? "Antigravity lost its network connection. Check any changes before retrying."
  : outcome === "error" ? "Antigravity recorded a provider error. Check the CLI and any changes before retrying." : undefined

// The host already closes the per-turn process tree when the adapter emits done.
// Resolve locally without sending session/cancel, which can discard a saved reply.
export class AgyWatchdog {
  private idle?: ReturnType<typeof setTimeout>
  private verify?: ReturnType<typeof setTimeout>
  private readonly tools = new Set<string>()
  private readonly completed = new Set<string>()
  private finish!: (reason: string | undefined) => void
  readonly result = new Promise<string | undefined>(resolve => { this.finish = resolve })

  constructor(private readonly check: () => Outcome, private readonly reviewPending: () => boolean,
    private readonly graceMs = 10_000, private readonly idleMs = 15 * 60_000) {}

  clear() {
    clearTimeout(this.verify)
    clearTimeout(this.idle)
    this.verify = undefined
  }

  activity(usage = false) {
    // Repeated accounting frames are not evidence that the agent is progressing.
    if (!usage) this.clear()
    if (this.reviewPending() || this.tools.size) return
    if (!usage) {
      this.idle = setTimeout(() => {
        if (this.reviewPending() || this.tools.size) return
        const failure = agyFailure(this.check())
        this.finish(failure ?? "Antigravity stopped responding. Completion is unconfirmed. Check any changes before retrying.")
      }, this.idleMs)
    } else if (!this.verify) {
      this.verify = setTimeout(() => {
        this.verify = undefined
        if (this.reviewPending() || this.tools.size) return
        const outcome = this.check()
        if (outcome) this.finish(agyFailure(outcome))
      }, this.graceMs)
    }
  }

  tool(id: string, status?: string | null) {
    if (status === "completed" || status === "failed") {
      this.tools.delete(id)
      this.completed.add(id)
    } else if (status || !this.completed.has(id)) this.tools.add(id)
    this.activity()
  }
}
