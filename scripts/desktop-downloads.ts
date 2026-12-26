import { desktopTag } from "../src/server/updater/version"

type Release = { tagName: string; body: string; assets: { name: string }[] }

export function desktopNotes(release: Release) {
  const tag = release.tagName
  if (desktopTag(tag) !== tag) throw new Error("Invalid release tag")
  const beta = tag.includes("-beta.")
  const heading = "## Desktop downloads"
  const lines = [heading, "", ...(beta ? [
    "| System | Processor | GitHub |", "| --- | --- | --- |",
  ] : [
    "| System | Processor | GitHub | StillOn mirror |", "| --- | --- | --- | --- |",
  ])]
  const mirror = "https://stillon.cc/downloads/" + tag
  for (const [os, cpu, label] of [
    ["macos", "arm64", "Apple silicon"], ["macos", "x64", "Intel"],
    ["windows", "x64", "Intel / AMD x64"], ["windows", "arm64", "ARM64"],
  ] as const) {
    const mac = os === "macos"
    const name = "StillOn-" + tag.slice(1) + "-" + os + "-" + cpu + "-unsigned" + (mac ? ".dmg" : "-setup.exe")
    if (!release.assets.some(asset => asset.name === name)) throw new Error("Missing installer: " + name)
    const link = "Download " + (mac ? "DMG" : "EXE")
    const github = "https://github.com/bzbj/stillon/releases/download/" + tag
    lines.push("| " + (mac ? "macOS" : "Windows") + " | " + label + " | [" + link + "](" + github + "/" + name + ") |" +
      (beta ? "" : " [" + link + "](" + mirror + "/" + name + ") |"))
  }
  if (release.body.split(/\r?\n/).includes(heading)) return release.body
  const downloads = [...lines, "",
    "These unsigned installers include Bun and the Connect tunnel client (frpc). First setup works without GitHub. Email verification and remote access require a network connection. Install and sign in to your coding agent separately.",
    "", beta ? "Beta installers are available here on GitHub. The regular update channel only offers stable versions." :
      "[Setup guide](https://stillon.cc/setup/) · [SHA-256](" + mirror + "/SHA256SUMS.txt) · The mirror may take up to 30 minutes to sync.",
  ].join("\n")
  const notes = release.body.trimEnd()
  return notes ? notes + "\n\n" + downloads : downloads
}

if (import.meta.main) process.stdout.write(desktopNotes(JSON.parse(await Bun.stdin.text())))
