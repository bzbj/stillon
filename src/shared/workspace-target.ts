export type WorkspaceTarget = {
  hostId?: string
  disambiguator?: string
  machine: string
  workspaceId: string
  name: string
  description?: string
  shared?: boolean
  unavailable?: boolean
}
export type WorkspaceProposal = {
  id: string
  label: string
  text: string
  scope: string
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
