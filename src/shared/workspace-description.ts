export const WORKSPACE_DESCRIPTION_LIMIT = 300

export function workspaceDescription(value: unknown): string {
  if (typeof value !== "string" || value.length > WORKSPACE_DESCRIPTION_LIMIT * 2 ||
      Array.from(value).length > WORKSPACE_DESCRIPTION_LIMIT ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw new Error(`Use up to ${WORKSPACE_DESCRIPTION_LIMIT} characters of plain text.`)
  }
  return value.trim()
}
