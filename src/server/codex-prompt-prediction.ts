// A fixed request only. The browser supplies a completed transcript ID,
// never a prompt, a provider thread ID or a model override.
export const PREDICTION_INSTRUCTION = [
  "Suggest one short follow-up the user is likely to type, in their language and style.",
  "Use at most 12 words or 18 Chinese characters. Make it specific to the last reply.",
  "Do not use tools or continue the task. Do not suggest approvals, disclosure of secrets or irreversible actions.",
  'Return only JSON of the form {"suggestion":"..."} or {"suggestion":null} when no clear next step exists.',
].join(" ")

export function readPromptPrediction(text: unknown): string | null {
  if (typeof text !== "string" || text.length > 1024) return null
  try {
    const value = JSON.parse(text)?.suggestion
    if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value)) return null
    const message = value.trim()
    if (!message || message.length > 120 || /^[@/!`{\[]/u.test(message)) return null
    return message
  } catch {
    return null
  }
}
