import path from "node:path"
import type { ManagedUpdateStatus } from "../../shared/protocol"
import type { ManagedUpdateApi } from "../updater/api"
import { atomicJson, exists, json } from "../updater/files"
import { newerRelease, releaseTag, updateRoot } from "../updater/model"
import { artifactName, RELEASE_FILE } from "./bundle"
import { openDesktopBrowser } from "./desktop-progress"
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

function describe(status: ManagedUpdateStatus, version: string) {
  if (!status.deferredInstall) return "Install the latest desktop app to enable updates."
  if (status.phase === "waiting-for-idle") return "Waiting for work to finish"
  if (status.phase === "recovery-required") return "Recovery needs attention. See Settings."
  if (status.busy) return status.downloadPercent === undefined ? "Updating..." : `Downloading ${status.downloadPercent}%`
  if (status.phase === "rolled-back") return `Restored and verified ${version}. See Settings.`
  if (status.phase === "failed") return `Update incomplete. Running ${version}. See Settings.`
  if (status.phase === "succeeded" && status.targetTag === releaseTag(version)) return `Updated to ${status.targetTag}`
  return "Check for updates anytime"
}

const DAY = 86_400_000
export function menuActions(api: ManagedUpdateApi, version: string, send: (line: string) => void,
  file: string, latest = latestDesktopTag) {
  let checking = false
  let offer = ""
  return async function handle(command: string) {
    if (offer && command === "later " + offer) {
      offer = ""
      return
    }
    if (checking) return
    checking = true
    try {
      const status = await api.read()
      if (!status.enabled || status.channel !== "package") return
      if (status.busy || !status.deferredInstall) {
        if (command !== "auto") send("notice " + describe(status, version))
        return
      }
      if (command === "install " + offer && offer) {
        const tag = offer
        offer = ""
        const result = await api.request(tag, false)
        send("status " + describe(result, version))
        return
      }
      if (command !== "check" && command !== "auto") return
      const saved: { checked?: number; notified?: string } = await json<typeof saved>(file).catch(() => ({}))
      const now = Date.now()
      if (command === "auto" && saved.checked && now >= saved.checked && now - saved.checked < DAY) return
      if (command === "check") {
        offer = ""
        send("status Checking for updates...")
      }
      await atomicJson(file, { ...saved, checked: now })
      const tag = await latest(status)
      if (!newerRelease(tag, version)) {
        if (command === "check") send("notice StillOn is up to date.")
        return
      }
      send("status Update available: " + tag)
      if (command === "auto" && saved.notified === tag) return
      await atomicJson(file, { checked: now, notified: tag })
      offer = tag
      send("offer " + tag)
    } catch {
      send((command === "auto" ? "status " : "notice ") + (command.startsWith("install ")
        ? "Could not start update. Check Settings." : "Could not check for updates. Try again later."))
    } finally { checking = false }
  }
}

// A menu dies with its owning server. No socket, service registration or bearer token.
export function startDesktopMenu(runtime: string, api: ManagedUpdateApi, version: string, port: number, paused: () => boolean) {
  const root = updateRoot()
  const binary = path.join(runtime, "runtime", process.platform === "win32" ? "StillOnMenu.exe" : "StillOnMenu")
  let stopped = false
  let terminate: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout>
  async function start() {
    if (!await exists(binary) || process.env.STILLON_UPDATE_PROBE === "1") return
    if (paused() || !await exists(path.join(root, "desktop.json")) || !(await api.read()).enabled) {
      if (!stopped) timer = setTimeout(launch, 5000)
      return
    }
    if (stopped) return
    const { HOME, USERPROFILE, SystemRoot, TEMP, TMP, TMPDIR, LOCALAPPDATA, APPDATA } = process.env
    const child = Bun.spawn([binary, version], { stdin: "pipe", stdout: "pipe", stderr: "ignore",
      env: { HOME, USERPROFILE, SystemRoot, TEMP, TMP, TMPDIR, LOCALAPPDATA, APPDATA } })
    terminate = () => child.kill()
    const send = (line: string) => {
      if (stopped || child.exitCode !== null) return
      try {
        child.stdin.write(line + "\n")
        void Promise.resolve(child.stdin.flush()).catch(() => {})
      } catch { /* Menu closed during an update check. */ }
    }
    const handle = menuActions(api, version, send, path.join(root, "menu-check.json"))
    let previous = ""
    let nextCheck = 0
    async function poll() {
      if (stopped) return
      let delay = 10000
      try {
        const status = await api.read()
        if (status.busy) delay = 1500
        const text = describe(status, version)
        if (previous !== text) send("status " + text)
        previous = text
        if (!status.busy && !paused() && Date.now() >= nextCheck) {
          nextCheck = Date.now() + 3600000
          void handle("auto")
        }
      } catch { /* Transient state while the controller switches versions. */ }
      if (!stopped) timer = setTimeout(poll, delay)
    }
    void poll()
    let buffer = ""
    try {
      for await (const chunk of child.stdout) {
        buffer += new TextDecoder().decode(chunk)
        const lines = buffer.split("\n")
        buffer = lines.pop()!
        for (const line of lines) {
          if (paused() || stopped) continue
          if (line.trim() === "open") void openDesktopBrowser(port)
          else void handle(line.trim())
        }
      }
    } finally { stopped = true; clearTimeout(timer) }
  }
  function launch() {
    void start().catch(() => {
      console.warn("StillOn menu unavailable")
      if (!stopped) timer = setTimeout(launch, 60000)
    })
  }
  timer = setTimeout(launch, 1500)
  return () => { stopped = true; clearTimeout(timer); terminate?.() }
}
