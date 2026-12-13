import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { latestDesktopTag, menuActions } from "./menu"
import { mirroredDownload } from "./updates"

const status = { enabled: true, deferredInstall: true, channel: "package", platform: "darwin", architecture: "arm64" } as const

test("manual checks bypass daily suppression and only an offered version can be installed once", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "menu-test-"))
  try {
    const lines: string[] = []
    const requests: unknown[] = []
    let checks = 0
    const handle = menuActions({ read: async () => status, request: async (...args) => { requests.push(args); return status } },
      "0.8.4", line => lines.push(line), path.join(root, "menu.json"), async () => { checks++; return "v0.8.5" })
    await handle("auto")
    await handle("auto")
    expect(checks).toBe(1)
    await handle("install v9.9.9")
    expect(requests).toEqual([])
    await handle("check")
    expect(lines.filter(v => v === "offer v0.8.5")).toHaveLength(2)
    await handle("install v0.8.5")
    await handle("install v0.8.5")
    expect(requests).toEqual([["v0.8.5", false]])
  } finally { await rm(root, { recursive: true, force: true }) }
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

test.if(process.platform === "win32")("the Windows tray compiles with the system compiler", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-tray-"))
  try {
    const compiler = path.join(process.env.WINDIR ?? "C:/Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe")
    const result = Bun.spawn([compiler, "/nologo", "/target:winexe", "/platform:anycpu", "/win32icon:packaging/windows/StillOn.ico",
      "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll", `/out:${path.join(root, "StillOnMenu.exe")}`, "packaging/windows/Menu.cs"],
      { stdout: "inherit", stderr: "inherit" })
    expect(await result.exited).toBe(0)
  } finally { await rm(root, { recursive: true, force: true }) }
}, 30000)
