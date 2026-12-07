import type { ArtifactKind } from "./file-prominence"

export const DEFAULT_ARTIFACT_LIMIT = 50
export const MAX_ARTIFACT_LIMIT = 200

export type ProjectArtifact = {
  path: string
  name: string
  kind: ArtifactKind
  size: number
  mtimeMs: number
  previewable: boolean
}

export type ProjectArtifactsResponse = { items: ProjectArtifact[]; partial: boolean }
