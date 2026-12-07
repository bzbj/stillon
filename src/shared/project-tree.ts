export const PROJECT_TREE_MAX_ENTRIES = 2000

export type ProjectTreeEntry = {
  name: string
  kind: "file" | "directory"
  size: number
  mtimeMs: number
  previewable: boolean
}

export type ProjectTreeResponse = {
  path: string
  entries: ProjectTreeEntry[]
  truncated: boolean
}

export function isHiddenEntryName(name: string) {
  return name.startsWith(".")
}

export function isHiddenTreePath(relativePath: string) {
  return relativePath.split("/").some(isHiddenEntryName)
}
