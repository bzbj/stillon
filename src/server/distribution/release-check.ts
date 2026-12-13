import type { ManagedUpdateStatus } from "../../shared/protocol"
import { releaseTag } from "../updater/model"
import { artifactName, RELEASE_FILE } from "./bundle"
import { updateNetwork } from "./update-network"
import { download, MIRROR } from "./updates"

export async function latestDesktopTag(status: ManagedUpdateStatus, get = download) {
  const network = await updateNetwork()
  for (const url of [MIRROR + "/latest.json", "https://api.github.com/repos/bzbj/stillon/releases/latest"]) {
    try {
      const release = JSON.parse(new TextDecoder().decode(await get(url, 1024 * 1024, network)))
      const tag = releaseTag(release.tag_name)
      const names = new Set(release.assets.map((item: { name: string }) => item.name))
      if (release.draft === false && release.prerelease === false && tag === release.tag_name &&
          names.has(RELEASE_FILE) && names.has(artifactName(tag, status.platform!, status.architecture!))) return tag
    } catch { /* Try the other official index. */ }
  }
  throw new Error("No complete release found")
}

// Share discovery across browser tabs. No timer or network request without a page.
export function releaseCheck(get = latestDesktopTag) {
  let expires = 0
  let pending: Promise<string | undefined> | undefined
  return (status: ManagedUpdateStatus) => {
    if (!pending || Date.now() >= expires) {
      expires = Date.now() + 86_400_000
      pending = get(status).catch(() => {
        expires = Date.now() + 300_000
        return undefined
      })
    }
    return pending
  }
}
