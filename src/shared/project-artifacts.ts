import type { ArtifactKind } from "./file-prominence"

export const DEFAULT_ARTIFACT_LIMIT = 50
export const MAX_ARTIFACT_LIMIT = 200

export type OutputSource = {
  chatId: string
  messageId: string
  deliveredAt: number
  title: string
}

export type ProjectArtifact = {
  path: string
  name: string
  kind: ArtifactKind | "file"
  size: number
  mtimeMs: number
  previewable: boolean
  missing?: boolean
  sources?: OutputSource[]
}

export type ProjectArtifactsResponse = { items: ProjectArtifact[]; partial: boolean; nextOffset?: number }
