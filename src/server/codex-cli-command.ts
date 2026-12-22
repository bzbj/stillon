import { execFile } from "node:child_process"
import { readFile, realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { findCliExecutable, resolveLocalCli } from "./cli-environment"

const exec = promisify(execFile)
const queryPackage = `
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
Get-AppxPackage -Name OpenAI.Codex -ErrorAction Stop |
  Where-Object { $_.PublisherId -in @('2p2nqsd0c76g0', '3k8sg7r9htsxt') } |
  Sort-Object { [version]$_.Version } -Descending |
  Select-Object -First 1 -ExpandProperty InstallLocation
`

async function run(command: string, args: string[]) {
  return (await exec(command, args, { timeout: 4000, maxBuffer: 128 * 1024, windowsHide: true, cwd: homedir() })).stdout.trim()
}

export function createDesktopDiscovery(platform: NodeJS.Platform, home = homedir(), execute = run,
  available = (file: string) => Boolean(findCliExecutable(file, process.env, platform))) {
  async function candidates() {
    if (platform === "darwin") {
      return ["/Applications", path.posix.join(home, "Applications")].map(directory =>
        path.posix.join(directory, "Codex.app/Contents/Resources/codex"))
    }
    if (platform !== "win32") return []
    const shell = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe")
    const root = await execute(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", queryPackage])
    if (!/^[a-z]:\\[^\r\n]+$/iu.test(root)) return []
    return [path.win32.join(root, "app/resources/codex.exe")]
  }

  async function discover() {
    for (const file of await candidates()) {
      if (!available(file)) continue
      try {
        // Reject bundles that cannot launch the subcommand used by StillOn.
        await execute(file, ["app-server", "--help"])
        return file
      } catch { /* Try the next location. */ }
    }
  }

  // Share concurrent probes. Never persist versioned Store paths or delay server startup.
  let cached: string | undefined
  let expires = 0
  let pending: Promise<string | undefined> | undefined
  return async () => {
    if (Date.now() < expires && (!cached || available(cached))) return cached
    pending ??= discover().catch(() => undefined).then(file => {
      cached = file
      expires = Date.now() + (file ? 60_000 : 5_000)
      return file
    }).finally(() => { pending = undefined })
    return pending
  }
}

// Resolve the package again on each launch. App updates can change the
// entrypoint while leaving the previous launcher on disk.
export function createChatGPTDiscovery(platform: NodeJS.Platform, home = homedir(), execute = run,
  directories = ["/Applications", path.join(home, "Applications")]) {
  let verified: string | undefined
  return async () => {
    if (platform !== "darwin") return
    for (const directory of directories) {
      const bundle = path.join(directory, "ChatGPT.app")
      const resources = path.join(bundle, "Contents/Resources")
      const pkg = path.join(resources, "codex-cli")
      try {
        const root = await realpath(bundle)
        const inside = async (file: string) => (await realpath(file)).startsWith(root + path.sep)
        const manifest = path.join(pkg, "codex-package.json")
        let file = path.join(resources, "codex")
        if (await stat(manifest).catch(error => {
          if (error.code !== "ENOENT") throw error
        })) {
          if (!await inside(manifest)) continue
          const { entrypoint } = JSON.parse(await readFile(manifest, "utf8"))
          if (typeof entrypoint !== "string" || !entrypoint || path.isAbsolute(entrypoint) ||
            entrypoint.split("/").includes("..")) continue
          file = path.join(pkg, entrypoint)
        }
        if (!findCliExecutable(file) || !await inside(file)) continue
        const info = await stat(file)
        const key = JSON.stringify([file, info.ino, info.size, info.mtimeMs])
        if (key !== verified) {
          await execute(file, ["app-server", "--help"])
          verified = key
        }
        return file
      } catch { /* Skip invalid or incompatible bundles. */ }
    }
  }
}

export const chatGPTCodex = createChatGPTDiscovery(process.platform)

export const codexResolver = Symbol("host Codex resolver")
export const desktopCodex = createDesktopDiscovery(process.platform)

export async function getCodexCliCommand(platform: NodeJS.Platform = process.platform, environment: NodeJS.ProcessEnv = process.env,
  discover = async () => await desktopCodex() ?? await chatGPTCodex()) {
  const resolve = (environment as { [codexResolver]?: () => Promise<string | undefined> })[codexResolver]
  if (resolve && !environment.CODEX_EXECUTABLE?.trim()) return await resolve() ?? (platform === "win32" ? "codex.cmd" : "codex")
  return resolveLocalCli("codex", environment, platform) ?? await discover() ?? (platform === "win32" ? "codex.cmd" : "codex")
}
