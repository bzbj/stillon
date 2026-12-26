import { expect, test } from "bun:test"
import { latestDesktopTag, releaseCheck } from "./release-check"
import { mirroredDownload } from "./updates"

const status = { enabled: true, deferredInstall: true, channel: "package", platform: "darwin", architecture: "arm64" } as const

test("concurrent pages share a release check and reopening uses its cached result", async () => {
  let calls = 0
  const check = releaseCheck(async () => { calls++; return "v1.2.3" })
  expect(calls).toBe(0)
  await Promise.all([check(status), check(status)])
  expect(await check(status)).toBe("v1.2.3")
  expect(calls).toBe(1)
})

test("discovery rejects incomplete releases and uses GitHub as fallback", async () => {
  const urls: string[] = []
  expect(await latestDesktopTag(status, async url => {
    urls.push(url)
    return new TextEncoder().encode(JSON.stringify({ tag_name: "v1.2.3", draft: false, prerelease: false,
      assets: urls.length === 1 ? [] : [{ name: "stillon-release.json" }, { name: "stillon-v1.2.3-darwin-arm64.tar.gz" }] }))
  })).toBe("v1.2.3")
  expect(urls).toEqual(["https://stillon.cc/downloads/latest.json", "https://api.github.com/repos/bzbj/stillon/releases/latest"])
  await expect(latestDesktopTag(status, async () => { throw new Error("offline") })).rejects.toThrow()
})

test("bounded package downloads try the same version on both hosts", async () => {
  const urls: string[] = []
  const url = "https://github.com/bzbj/stillon/releases/download/v1.2.3/stillon-release.json"
  await mirroredDownload(url, 123, undefined, undefined, async (source, limit) => {
    expect(limit).toBe(123)
    urls.push(source)
    if (urls.length === 1) throw new Error("offline")
    return new Uint8Array()
  })
  expect(urls).toEqual(["https://stillon.cc/downloads/v1.2.3/stillon-release.json", url])
})

test("a Beta cannot enter the regular feed even when marked as a final release", async () => {
  for (const [tag, prerelease, draft] of [["v0.9.8-beta.1", false, false], ["v0.9.8", true, false], ["v0.9.8", false, true]]) {
    const get = async () => new TextEncoder().encode(JSON.stringify({ tag_name: tag, prerelease, draft,
      assets: [{ name: "stillon-release.json" }, { name: `stillon-${tag}-darwin-arm64.tar.gz` }] }))
    await expect(latestDesktopTag(status, get)).rejects.toThrow("No complete release")
  }
})
