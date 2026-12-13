import { detectSystemProxy, resolveAgentProxyForUrl } from "../agent-network"

// Resolve once per preparation, independently of agent settings and loopback traffic.
export async function updateNetwork(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  detect = detectSystemProxy,
): Promise<NodeJS.ProcessEnv | undefined> {
  if (!["win32", "darwin", "linux"].includes(platform)) return undefined
  const explicit = ["HTTPS_PROXY", "ALL_PROXY", "HTTP_PROXY"].some(name =>
    environment[name]?.trim() || environment[name.toLowerCase()]?.trim())
  if (explicit) return environment

  const { settings } = await detect({ platform })
  // An HTTP-only system mapping does not apply to HTTPS. A single server
  // for all protocols is already mapped to httpsProxy by the detector.
  return {
    HTTPS_PROXY: settings?.httpsProxy || undefined,
    NO_PROXY: [environment.NO_PROXY, environment.no_proxy, settings?.noProxy].filter(Boolean).join(","),
  }
}

export async function releaseResponse(
  url: string,
  network: NodeJS.ProcessEnv | undefined,
  fetcher: (url: URL | string, init: RequestInit) => Promise<Response> = fetch,
) {
  const discovery = url.endsWith("/latest.json") || url.endsWith("/releases/latest")
  const init = { signal: AbortSignal.timeout(discovery ? 12_000 : 300_000),
    headers: { Accept: discovery ? "application/json" : "application/octet-stream" } }
  if (!network) return fetcher(url, init)

  // GitHub redirects to signed asset URLs. Re-evaluate bypass rules for
  // each destination and keep the same timeout across the redirect chain.
  let target = new URL(url)
  for (let hop = 0; hop <= 10; hop++) {
    if (target.protocol !== "https:" || target.username || target.password) {
      throw new Error("Invalid release download destination.")
    }
    const proxy = resolveAgentProxyForUrl(target, network) || null
    const options = { ...init, redirect: "manual" as const, proxy }
    let response: Response
    try {
      response = await fetcher(target, options)
    } catch {
      throw new Error(`Release download failed (${proxy ? "proxy" : "direct"}). Check network and proxy settings, then retry.`)
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    await response.body?.cancel()
    const location = response.headers.get("location")
    const next = location && URL.parse(location, target)
    if (!next) throw new Error("Invalid release download redirect.")
    target = next
  }
  throw new Error("Too many release download redirects.")
}
