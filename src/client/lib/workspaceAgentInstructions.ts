const validId = /^[a-zA-Z0-9_-]{1,128}$/

export function workspaceAgentInstructions(workspaceId: string, hostId: string, origin = "https://connect.stillon.cc") {
  if (!validId.test(workspaceId) || !validId.test(hostId)) return ""
  let link: URL
  try { link = new URL(origin) } catch { return "" }
  const localTest = ["127.0.0.1", "localhost", "[::1]"].includes(link.hostname) && link.protocol === "http:"
  if (link.origin !== origin || !(link.protocol === "https:" || localTest)) return ""
  link.pathname = "/workspace"
  link.search = new URLSearchParams({ host: hostId, workspace: workspaceId }).toString()
  return [
    "Open this StillOn workspace in my browser and confirm its name. If sign-in is needed, let me sign in. Wait for my approval before sending any task.",
    link.href,
  ].join("\n")
}
