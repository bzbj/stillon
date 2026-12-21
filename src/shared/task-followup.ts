// Device heartbeat payload. Contains routing identifiers only, never conversation data.
export type TaskRevision = { task: string; revision: number }
export type TaskNotice = TaskRevision & { state: "running" | "completed" | "failed" | "cancelled"; pending: boolean }
export type TaskBeat = { changes: TaskNotice[]; received: TaskRevision[] }
export type TaskDelivery = {
  watch: { task: string; chat: string; run: string; workspace: string }[]
  notices: TaskNotice[]
  recorded: TaskRevision[]
}
export type TaskQuestion = { messageId: string; questions: { title: string; options?: string[] | null }[] }
export type TaskSnapshot = {
  chat: string
  state: TaskNotice["state"]
  text: string
  questions: TaskQuestion[]
  takenOver?: boolean
  uncertain?: boolean
}
export type TaskCard = TaskSnapshot & {
  sentAt?: number
  receivedAt?: number
  prompt?: string
  url?: string
  destination?: string
  taskId: string
  label: string
  delivery: string
  mode: string
  canCancel: boolean
}
