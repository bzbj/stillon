export const WORKSPACE_FILE_LIMIT = 10 * 1024 * 1024
export const WORKSPACE_FILE_COUNT = 50
export const RECENT_WORKSPACE_LIMIT = 5

export const COLLABORATION_MS = 30 * 24 * 60 * 60 * 1000

export type RetiredAccess = { kind: "session" | "consent"; id: string }
export type AccessUpdate = { acknowledged: boolean; revoked: string[] }

export type WorkspaceGrant = {
  hostId?: string
  workspaceId: string
  label: string
  browse?: boolean
  description?: string
  shared?: boolean
  authorizedUntil?: number
}

export type WorkspaceComputer = {
  hostId: string
  hostName: string
  online: boolean
  shared?: boolean
}

export type WorkspaceTarget = {
  /** Opaque identity of the picker choice. Not an authorization by itself. */
  collaboration?: string
  hostId?: string
  disambiguator?: string
  machine: string
  workspaceId: string
  name: string
  description?: string
  shared?: boolean
  teamDelivery?: boolean
  taskUploads?: boolean
  unavailable?: boolean
}
export type WorkspaceProposal = {
  id: string
  label: string
  text: string
  scope: string
}
export type WorkspaceConnection = Pick<WorkspaceTarget, "machine" | "name" | "disambiguator" | "shared"> & {
  requestId: string
  authorizedUntil?: number
  description?: string
}
export function targetKey(t: Pick<WorkspaceTarget, "hostId" | "workspaceId">) {
  return (t.hostId ?? "") + ":" + t.workspaceId
}
export function matchesTarget(t: WorkspaceTarget, input: string) {
  const haystack = [t.machine, t.name, t.description, t.workspaceId].join(" ").toLowerCase()
  return input
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => haystack.includes(word))
}
