import { useEffect, useState } from "react"
import type { GithubRelease } from "./SettingsPage"

type ParsedReleaseVersion = {
  core: [number, number, number, number]
  prerelease: string[]
}

export function normalizeReleaseVersion(version: string) {
  return version.trim().replace(/^v/i, "")
}

function parseReleaseVersion(version: string): ParsedReleaseVersion | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
    normalizeReleaseVersion(version)
  )
  if (!match) return null

  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 0)],
    prerelease: match[5]?.split(".") ?? [],
  }
}

function compareNumericIdentifiers(left: string, right: string) {
  const normalizedLeft = left.replace(/^0+(?=\d)/, "")
  const normalizedRight = right.replace(/^0+(?=\d)/, "")
  if (normalizedLeft.length !== normalizedRight.length) {
    return normalizedLeft.length > normalizedRight.length ? 1 : -1
  }
  if (normalizedLeft === normalizedRight) return 0
  return normalizedLeft > normalizedRight ? 1 : -1
}

function compareParsedReleaseVersions(left: ParsedReleaseVersion, right: ParsedReleaseVersion) {
  for (let index = 0; index < left.core.length; index += 1) {
    if (left.core[index] === right.core[index]) continue
    return left.core[index] > right.core[index] ? 1 : -1
  }

  if (left.prerelease.length === 0 || right.prerelease.length === 0) {
    if (left.prerelease.length === right.prerelease.length) return 0
    return left.prerelease.length === 0 ? 1 : -1
  }

  const longestPrerelease = Math.max(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < longestPrerelease; index += 1) {
    const leftIdentifier = left.prerelease[index]
    const rightIdentifier = right.prerelease[index]
    if (leftIdentifier === undefined || rightIdentifier === undefined) {
      if (leftIdentifier === rightIdentifier) return 0
      return leftIdentifier === undefined ? -1 : 1
    }
    if (leftIdentifier === rightIdentifier) continue

    const leftIsNumeric = /^\d+$/.test(leftIdentifier)
    const rightIsNumeric = /^\d+$/.test(rightIdentifier)
    if (leftIsNumeric && rightIsNumeric) {
      return compareNumericIdentifiers(leftIdentifier, rightIdentifier)
    }
    if (leftIsNumeric !== rightIsNumeric) return leftIsNumeric ? -1 : 1
    return leftIdentifier > rightIdentifier ? 1 : -1
  }

  return 0
}

export function compareReleaseVersions(left: string, right: string): number | null {
  const parsedLeft = parseReleaseVersion(left)
  const parsedRight = parseReleaseVersion(right)
  if (!parsedLeft || !parsedRight) return null
  return compareParsedReleaseVersions(parsedLeft, parsedRight)
}

export function getNewerStableRelease(releases: GithubRelease[], currentVersion: string) {
  const parsedCurrentVersion = parseReleaseVersion(currentVersion)
  if (!parsedCurrentVersion) return null

  let availableRelease: GithubRelease | null = null
  let parsedAvailableVersion: ParsedReleaseVersion | null = null

  for (const release of releases) {
    if (release.draft || release.prerelease) continue

    const parsedReleaseVersion = parseReleaseVersion(release.tag_name)
    if (!parsedReleaseVersion || parsedReleaseVersion.prerelease.length > 0) continue
    if (compareParsedReleaseVersions(parsedReleaseVersion, parsedCurrentVersion) <= 0) continue

    if (!parsedAvailableVersion || compareParsedReleaseVersions(parsedReleaseVersion, parsedAvailableVersion) > 0) {
      availableRelease = release
      parsedAvailableVersion = parsedReleaseVersion
    }
  }

  return availableRelease
}

export const DOWNLOAD_PAGE = "https://stillon.cc/setup/"
export const UPGRADE_PROMPT = "Follow https://github.com/bzbj/stillon/blob/main/UPGRADE.md to upgrade StillOn to the latest stable release on this computer, leave my files in place, and verify the app opens."

const day = 86_400_000
let cachedTag: string | undefined
let nextCheck = 0
let pending: Promise<void> | undefined

// Only read release metadata. Never contact the host updater or fetch an asset.
async function checkLatest() {
  if (Date.now() < nextCheck) return
  if (pending) return pending
  pending = fetch("https://api.github.com/repos/bzbj/stillon/releases/latest", {
    credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(10_000),
  }).then(async response => {
    if (!response.ok) throw new Error("Release metadata unavailable")
    const release = await response.json()
    if (release.draft !== false || release.prerelease !== false || typeof release.tag_name !== "string"
      || !/^v?\d+\.\d+\.\d+(?:\.\d+)?$/.test(release.tag_name)) return
    cachedTag = release.tag_name
    nextCheck = Date.now() + day
  }).catch(() => {
    // Keep the last known release when GitHub is unavailable.
  }).finally(() => {
    nextCheck = Math.max(nextCheck, Date.now() + 3_600_000)
    pending = undefined
  })
  return pending
}

export function useNewerRelease(enabled: boolean, currentVersion: string) {
  const [tag, setTag] = useState(cachedTag)
  useEffect(() => {
    if (!enabled) return
    let active = true
    const check = async () => {
      if (document.hidden) return
      await checkLatest()
      if (active) setTag(cachedTag)
    }
    void check()
    const timer = setInterval(check, 3_600_000)
    document.addEventListener("visibilitychange", check)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [enabled])
  return enabled && tag && compareReleaseVersions(tag, currentVersion) === 1 ? tag : undefined
}
