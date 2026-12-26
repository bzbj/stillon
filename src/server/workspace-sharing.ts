import type { createConnector } from "./connect/connector"
import { ConnectorError } from "./connect/connector"
import type { Ingress } from "./connect/ingress"
import type { EventStore } from "./event-store"
import { boundedBody } from "./appearance-assets"

export async function handleWorkspaceSharing(request: Request, ingress: Ingress, connector: Awaited<ReturnType<typeof createConnector>> | null, store: EventStore, team: ReturnType<typeof import("./team-at").teamAt>) {
  if (new URL(request.url).pathname !== "/api/workspace-sharing") return null
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
  if (ingress.kind === "remote" && ingress.workspaceId) return request.method === "GET"
    ? json({ mode: "guest", workspaceId: ingress.workspaceId, portalUrl: connector?.status().origin, workspaces: [] }) : json({ error: "OWNER_ONLY" }, 403)
  if (ingress.kind !== "local" && ingress.kind !== "remote") return json({ error: "OWNER_ONLY" }, 403)
  if (!connector) return json({ error: "CONNECTOR_STARTING" }, 503)
  const host = connector.status().hostId
  if (!host) return json({ mode: "owner", configured: false, workspaces: [] }, request.method === "GET" ? 200 : 409)
  const snapshot = async (refresh:boolean) => {
    const result = await connector.workspaceSharing({operation:"list"},refresh)
    return {...result,workspaces:result.workspaces.map(w => ({...w,members:w.members.map(m =>
      ({...m,teamAt:team.allows(host,w.workspaceId,m.id),collaboration:team.full(host,w.workspaceId,m.id)}))}))}
  }
  try {
    if (request.method === "GET") return json({ mode: "owner", configured: true, ...await snapshot( new URL(request.url).searchParams.get("refresh") === "1") })
    if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405)
    const input = JSON.parse((await boundedBody(request, 4096)).toString("utf8"))
    if (!input || !["invite", "remove", "stop", "teamAt"].includes(input.operation) || typeof input.workspaceId !== "string") return json({ error: "INVALID_BODY" }, 400)
    const project = store.getProject(input.workspaceId)
    if (!project) return json({ error: "WORKSPACE_NOT_FOUND" }, 404)
    if (input.operation === "teamAt") {
      if (typeof input.enabled !== "boolean" || typeof input.memberId !== "string") return json({error:"INVALID_BODY"},400)
      const view = await snapshot(true)
      const member = view.workspaces.find(w => w.workspaceId === project.id)?.members.find(m => m.id === input.memberId)
      if (!member || member.status !== "joined" || connector.status().hostId !== host) return json({error:"MEMBER_UNAVAILABLE"},409)
      if (input.enabled && member.canDelegate !== true) return json({error:"DELEGATION_UNAVAILABLE"},403)
      team.set(host,project.id,member.id,input.enabled,input.collaboration === true)
      member.collaboration = team.full(host,project.id,member.id)
      member.teamAt = input.enabled
      return json({mode:"owner", configured:true,...view})
    }
    const payload = { operation: input.operation, workspaceId: project.id, title: (project.sidebarTitle ?? project.title).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 256) || "Workspace",
      ...(input.operation === "invite" ? { email: input.email } : {}), ...(input.operation === "remove" ? { memberId: input.memberId } : {}) }
    const result = await connector.workspaceSharing(payload)
    return json({ mode: "owner", configured: true, ...result, ...await snapshot(false) })
  } catch (error) { return json({ error: error instanceof ConnectorError ? error.code : "SHARING_UNAVAILABLE" }, error instanceof ConnectorError ? error.status : 503) }
}
