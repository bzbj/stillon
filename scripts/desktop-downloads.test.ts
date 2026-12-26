import { expect, test } from "bun:test"
import { desktopNotes } from "./desktop-downloads"

test("publish only complete installer tables and keep the original notes once", () => {
  const assets = ["macos-arm64-unsigned.dmg", "macos-x64-unsigned.dmg", "windows-x64-unsigned-setup.exe",
    "windows-arm64-unsigned-setup.exe"].map(name => ({ name: "StillOn-1.2.3-" + name }))
  const release = { tagName: "v1.2.3", body: "Original release notes", assets }
  const body = desktopNotes(release)
  for (const { name } of assets) {
    expect(body).toContain("https://github.com/bzbj/stillon/releases/download/v1.2.3/" + name)
    expect(body).toContain("https://stillon.cc/downloads/v1.2.3/" + name)
  }
  const downloads = desktopNotes({ ...release, body: "" })
  expect(downloads.startsWith("## Desktop downloads")).toBe(true)
  expect(body).toBe(release.body + "\n\n" + downloads)
  expect(desktopNotes({ ...release, body: release.body + "\n" })).toBe(body)
  expect(desktopNotes({ ...release, body })).toBe(body)
  expect(() => desktopNotes({ ...release, assets: assets.slice(1) })).toThrow("Missing installer")
})

test("a Beta lists its four installers without nonexistent mirror links", () => {
  const assets = ["macos-arm64-unsigned.dmg", "macos-x64-unsigned.dmg", "windows-x64-unsigned-setup.exe",
    "windows-arm64-unsigned-setup.exe"].map(name => ({ name: "StillOn-0.9.8-beta.1-" + name }))
  const body = desktopNotes({ tagName: "v0.9.8-beta.1", assets, body: "" })
  for (const { name } of assets) expect(body).toContain("/download/v0.9.8-beta.1/" + name)
  expect(body).not.toContain("stillon.cc/downloads")
})
