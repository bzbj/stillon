import { z } from "zod"
import type { ClientCommand } from "../shared/protocol"

export const workspace = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/)
export const conversationId = z.string().min(1).max(256)
export const listInput = z.object({workspaceId:workspace}).strict()
export const messagesInput = listInput.extend({
  conversationId, before:z.string().min(1).max(256).optional(),
})
const control = listInput.extend({
  conversationId, operationId:z.string().regex(/^\d{13}-[\w-]{16,80}$/),
})
export const cancelInput = control.extend({runId:z.string().min(1).max(256)})
export const answerInput = control.extend({
  messageId:z.string().min(1).max(512),
  values:z.array(z.string().trim().min(1).max(4000)).min(1).max(32),
})
export const controlInput = z.union([cancelInput,answerInput])
export function controlCommand(input:z.infer<typeof controlInput>) {
  const chatId = input.conversationId
  return ("runId" in input
    ? {type:"chat.cancel",chatId,runId:input.runId}
    : {type:"chat.answerConversationQuestion",chatId,messageId:input.messageId,values:input.values}
  ) satisfies ControlCommand
}
type ControlCommand = Extract<ClientCommand,{type:"chat.cancel" | "chat.answerConversationQuestion"}>

export const pageFields = {
  query: z.string().trim().min(1).max(256).optional(),
  offset: z.number().int().nonnegative().max(0x7fffffff).optional(),
}
export const messageFields = {
  conversationId, before: z.string().min(1).max(512).optional(),
  part: z.number().int().nonnegative().max(0x7fffffff).optional(),
}
export const fileFields = {
  ...pageFields,
  path: z.string().max(1024).optional(),
  view: z.enum(["tree","outputs"]).optional(),
}
export const browseInput = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("conversations"), ...pageFields}).strict(),
  z.object({kind:z.literal("messages"), ...messageFields}).strict(),
  z.object({kind:z.literal("files"), ...fileFields}).strict(),
  z.object({kind:z.literal("download"), fileRef:z.string().min(1).max(6144)}).strict(),
])
