import { z } from "zod"

const query = z.object({
  workspaceId: z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/),
  before: z.string().uuid().optional(),
  limit: z.string().regex(/^(?:[1-9]|10)$/).default("5").transform(Number),
}).strict()

export function historyQuery(params: URLSearchParams) {
  const values = Object.fromEntries(params)
  if (Object.keys(values).length !== params.size) return null
  const parsed = query.safeParse(values)
  return parsed.success ? parsed.data : null
}

export type HistoryRow = { id: string; chat: string; run: string; turns: number }
export type HistoryQuery = z.output<typeof query>

// Page by the latest accepted task in each thread. Check the boundary AFTER
// grouping, otherwise earlier turns reappear on subsequent pages.
export function historyPage(rows: HistoryRow[], limit: number) {
  return {
    rows: rows.slice(0, limit),
    nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
  }
}

export function historyEntry(row: HistoryRow, origin: string, lastType: string | undefined) {
  const state = lastType?.startsWith("run.") ? lastType.slice(4)
    : lastType === "input.required" ? "input_required" : "running"
  return {
    threadId: row.chat,
    taskId: row.id,
    turns: row.turns,
    state,
    conversationUrl: origin + "/chat/" + encodeURIComponent(row.chat),
  }
}
