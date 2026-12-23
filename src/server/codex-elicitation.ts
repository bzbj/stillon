import { z } from "zod"
import type { HarnessToolRequest } from "./harness-types"

// Only accept forms that can be represented losslessly by the existing choice UI.
// Never open URLs, collect free-form secrets or silently submit default values.
const field = z.object({
  title: z.string().optional(), description: z.string().optional(),
}).and(z.discriminatedUnion("type", [
  z.object({ type: z.literal("boolean") }),
  z.object({ type: z.literal("string"), enum: z.array(z.string().min(1).max(120)).min(1).max(10) }),
]))
const form = z.object({
  mode: z.literal("form"), serverName: z.string().min(1), message: z.string(),
  requestedSchema: z.object({
    type: z.literal("object"), properties: z.record(z.string(), field),
    required: z.array(z.string()).optional(),
  }),
})

export async function answerMcpForm(params: unknown, ask: (tool: HarnessToolRequest["tool"]) => Promise<unknown>) {
  const decline = { action: "decline", content: null, _meta: null }
  const parsed = form.safeParse(params)
  if (!parsed.success) return decline
  const { serverName, message, requestedSchema } = parsed.data
  const fields = Object.entries(requestedSchema.properties)
  if (fields.length > 4 || requestedSchema.required?.some(key => !Object.hasOwn(requestedSchema.properties, key))) return decline
  const questions = fields.map(([key, spec], index) => ({
    id: "field" + index, header: spec.title || key,
    question: [serverName, message, key, spec.description].filter(Boolean).join("\n"),
    options: (spec.type === "boolean" ? ["Yes", "No"] : spec.enum).map(label => ({ label })),
  }))
  questions.push({ id: "confirm", header: "MCP", question: serverName + "\n" + message,
    options: [{ label: "Submit" }, { label: "Decline" }] })
  const response = await ask({ kind: "tool", toolKind: "ask_user_question", toolName: "AskUserQuestion",
    toolId: crypto.randomUUID(), input: { questions }, rawInput: { questions } })
  const answers = (response as { answers?: Record<string, string[]> } | null)?.answers
  if (!Array.isArray(answers?.confirm) || answers.confirm.length !== 1 || answers.confirm[0] !== "Submit") return decline
  const content: Record<string, boolean | string> = Object.create(null)
  for (const [index, [key, spec]] of fields.entries()) {
    const values = answers["field" + index]
    if (!Array.isArray(values) || values.length !== 1 || !questions[index]!.options.some(option => option.label === values[0])) return decline
    content[key] = spec.type === "boolean" ? values[0] === "Yes" : values[0]!
  }
  return { action: "accept", content, _meta: null }
}
