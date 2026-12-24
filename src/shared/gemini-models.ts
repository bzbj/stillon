import { z } from "zod"

const id = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f]+$/u)
const label = z.string().trim().min(1).max(256)
export const geminiModelsSchema = z.array(z.object({ id, label })).min(1).max(256)

const legacy = z.object({ models: z.object({
  availableModels: z.array(z.object({ modelId: id, name: label.optional() })),
}) })
const option = z.object({ value: id, name: label })
const select = z.object({ id, category: z.string().optional(), type: z.literal("select"),
  options: z.array(z.union([option, z.object({ options: z.array(option) })])) })

// Gemini CLI 0.74 exposes the original ACP models field. Newer agents may
// instead expose a model selector (possibly grouped) in session config.
export function geminiListing(response: unknown) {
  const config = z.object({ configOptions: z.array(z.unknown()) }).safeParse(response)
  const selector = config.success ? config.data.configOptions.map(item => select.safeParse(item).data)
    .find(item => item?.category === "model" || item?.id === "model") : undefined
  const models = selector
    ? selector.options.flatMap(item => "options" in item ? item.options : [item]).map(item => ({ id: item.value, label: item.name }))
    : legacy.safeParse(response).data?.models.availableModels.map(item => ({ id: item.modelId, label: item.name ?? item.modelId })) ?? []
  return { configId: selector?.id, models: [...new Map(models.filter(m => m.id !== "default").map(m => [m.id, m])).values()] }
}

export const GEMINI_MEDIA_LIMIT = 12 * 1024 * 1024
export function isGeminiMedia(file: { kind: string; mimeType: string }) {
  return file.kind === "image" || /^(?:(?:image|audio|video)\/|application\/pdf$)/i.test(file.mimeType)
}
