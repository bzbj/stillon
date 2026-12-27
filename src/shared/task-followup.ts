// Device heartbeat payload. Contains routing identifiers only, never conversation data.
export type TaskRevision = { task: string; revision: number }
export type TaskNotice = TaskRevision & { state: "running" | "completed" | "failed" | "cancelled"; pending: boolean }
export type TaskBeat = { changes: TaskNotice[]; received: TaskRevision[] }
export type TaskDelivery = {
  watch: { task: string; chat: string; run: string; workspace: string; shared?: boolean }[]
  notices: (TaskNotice | TaskRevision)[]
  recorded: TaskRevision[]
}
export type TaskQuestion = { async?: boolean; messageId: string; questions: { title: string; options?: string[] | null }[] }
export type TaskSnapshot = {
  shared?: boolean
  chat: string
  state: TaskNotice["state"]
  text: string
  questions: TaskQuestion[]
  takenOver?: boolean
  uncertain?: boolean
}
// A host-supplied summary works even when this client has no specialized view.
export type WorkspaceActivity = { id: string; at: number; label: string; summary: string }
export type ResultReceipt = {name:string; bytes:number; sha256:string; path:string; url:string}
export type TaskCard = TaskSnapshot & {
  verified?: {name:string;size:number;sha256:string}[]
  resultFiles?: ResultReceipt[]
  resultError?: string
  files?: string[]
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
