export class DelegationBusyError extends Error {}
export interface Delegation {
  ownerSession?: boolean
  workspaceFiles?: { grant:string; attachments:import("../shared/types").ChatAttachment[]; task?:string; accepted?:boolean }
  chain: string[]
  root: string
  pending: { count: number }
}

export function checkDestination(context: Delegation, workspace: string) {
  if (context.chain.includes(workspace)) throw new Error("Workspace delegation cycle")
  if (context.chain.length > 3) throw new Error("Delegation depth exceeded")
}
