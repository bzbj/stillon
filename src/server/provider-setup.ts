import { newerCliVersion } from "./provider-cli-installation"
import { installCodex, managedVersion } from "./managed-codex"
import { isAddonProvider } from "../shared/types"
import type { ProviderAddons } from "./provider-addons"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmod, mkdir, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type { AgentProvider } from "../shared/types"
import type { ProviderSetupStatus } from "../shared/provider-setup"
import { findCliExecutable } from "./cli-environment"
import { getCodexCliCommand } from "./codex-cli-command"
import { getClaudeCliCommand } from "./claude-executable"

const exec = promisify(execFile)
type Runner = (command: string, args: string[], environment: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string }>
const run: Runner = async (command, args, env) => {
  try { const result = await exec(command, args, { env, cwd: env.HOME ?? env.USERPROFILE ?? homedir(), timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true }); return { code: 0, stdout: result.stdout } }
  catch (error) {
    const result = error as { code?: string | number; stdout?: string }
    if (result.code === 1) return { code: 1, stdout: result.stdout ?? "" }
    throw new Error("The CLI could not be checked. Verify its path or recheck after fixing the installation.")
  }
}
const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`
const keptEnvironment = /^(PATH|HOME|USERPROFILE|CODEX_HOME|CLAUDE_CONFIG_DIR|XDG_CONFIG_HOME|OPENAI_API_KEY|CODEX_API_KEY|CODEX_ACCESS_TOKEN|ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|http_proxy|https_proxy|all_proxy|no_proxy|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS)$/u

export function providerTerminalScript(options: { platform: NodeJS.Platform; environment: NodeJS.ProcessEnv; executable?: string; provider: AgentProvider; action: "login" | "install" }) {
  const { platform, environment, provider, action } = options
  const home = environment.HOME ?? environment.USERPROFILE ?? homedir()
  const vars = Object.entries(environment).filter(([key, value]) => keptEnvironment.test(key) && value !== undefined)
  if (vars.some(([, value]) => value!.includes("\0"))) throw new Error("The CLI environment contains an invalid value.")
  const args = provider === "codex" ? ["login"] : ["auth", "login"]
  const message = "Return to StillOn and click Check sign-in or Recheck installation."
  if (platform === "win32") {
    const command = action === "install"
      ? `irm https://${provider === "codex" ? "chatgpt.com/codex" : "claude.ai"}/install.ps1 | iex`
      : `& ${psQuote(options.executable!)} ${args.map(psQuote).join(" ")}`
    return ["$ErrorActionPreference = 'Stop'", "Remove-Item -LiteralPath $PSCommandPath -Force", ...vars.map(([key, value]) => `$env:${key} = ${psQuote(value!)}`), `Set-Location -LiteralPath ${psQuote(home)}`, command, `Write-Host ${psQuote(message)}`].join("\r\n")
  }
  const command = action === "install"
    ? provider === "codex" ? "curl -fsSL https://chatgpt.com/codex/install.sh | sh" : "curl -fsSL https://claude.ai/install.sh | bash"
    : `${shellQuote(options.executable!)} ${args.map(shellQuote).join(" ")}`
  return ["#!/bin/sh", 'rm -- "$0"', ...vars.map(([key, value]) => `export ${key}=${shellQuote(value!)}`), `cd ${shellQuote(home)} || exit 1`, command, "result=$?", `printf '\\n%s\\n' ${shellQuote(message)}`, "printf 'Press Enter to close this window. '; read -r answer", 'exit "$result"'].join("\n") + "\n"
}

export function createProviderSetup(options: {
  dataDir: string; getEnvironment: () => Promise<NodeJS.ProcessEnv>; platform?: NodeJS.Platform
  addons?: ProviderAddons
  reserve?: () => Promise<() => void>
  install?: typeof installCodex
  run?: Runner; launch?: (command: string, args: string[]) => Promise<void>
}) {
  const platform = options.platform ?? process.platform
  const runner = options.run ?? run
  const launch = options.launch ?? (async (command, args) => { await exec(command, args, { windowsHide: true, timeout: 10_000 }) })
  const executable = async (provider: AgentProvider, environment: NodeJS.ProcessEnv) => findCliExecutable(provider === "codex" ? await getCodexCliCommand(platform, environment) : getClaudeCliCommand({ platform, environment }), environment, platform)
  function source(file: string) {
    if (file.startsWith(path.join(options.dataDir, "engines", "codex") + path.sep)) return "StillOn" as const
    if (/\/ChatGPT\.app\/Contents\/Resources\//i.test(file)) return "ChatGPT" as const
    if (/Codex\.app\/Contents\/Resources\/codex$|WindowsApps[\\/]OpenAI\.Codex_/i.test(file)) return "Codex App" as const
    return "External" as const
  }
  async function status(provider: AgentProvider, canOpenTerminal: boolean): Promise<ProviderSetupStatus> {
    const environment = await options.getEnvironment()
    if (isAddonProvider(provider)) {
      if (options.addons) return options.addons.status(provider, canOpenTerminal)
      return { provider, platform, canOpenTerminal: false, installed: false, state: "missing", message: "Install the provider add-on in Settings → Add-ons." }
    }
    const cli = await executable(provider, environment)
    const base = { provider, platform, canOpenTerminal: canOpenTerminal && ["win32", "darwin"].includes(platform) }
    if (!cli) return { ...base, state: "missing", installed: false }
    try {
      const version = await runner(cli, ["--version"], environment)
      if (version.code !== 0) throw new Error("The existing CLI cannot start. Repair its installation or select another executable.")
      const auth = await runner(cli, provider === "codex" ? ["login", "status"] : ["auth", "status"], environment)
      const origin = provider === "codex" ? source(cli) : undefined
      const installedVersion = version.stdout.trim().replace(/^codex-cli /, "")
      const managedUpdate = origin === "StillOn" && newerCliVersion(managedVersion, installedVersion) ? managedVersion : undefined
      return { ...base, source: origin, managedUpdate, installed: true, executable: cli, version: version.stdout.trim().slice(0, 120), state: auth.code === 0 ? "ready" : "signed-out" }
    } catch (error) { return { ...base, installed: true, executable: cli, state: "error", message: error instanceof Error ? error.message : "Could not check this CLI." } }
  }
  async function openTerminal(provider: AgentProvider, action: "login" | "install") {
    if (isAddonProvider(provider)) throw new Error("Install and configure this agent with its official CLI, then recheck here.")
    if (!["darwin", "win32"].includes(platform)) throw new Error("Open a local terminal on this computer and follow the official CLI guide.")
    const environment = await options.getEnvironment()
    const cli = await executable(provider, environment)
    if (action === "install" && cli) throw new Error("An existing CLI was found. Recheck it or sign in instead of reinstalling.")
    if (action === "login" && !cli) throw new Error("CLI not found. Recheck the existing installation before signing in.")
    const directory = path.join(options.dataDir, "setup")
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const file = path.join(directory, `${randomUUID()}.${platform === "win32" ? "ps1" : "command"}`)
    await writeFile(file, (platform === "win32" ? "\uFEFF" : "") + providerTerminalScript({ platform, environment, executable: cli, provider, action }), { mode: 0o700 })
    try {
      if (platform === "darwin") { await chmod(file, 0o700); await launch("/usr/bin/open", ["-a", "Terminal", file]) }
      else {
        const shell = path.win32.join(environment.SystemRoot ?? environment.SYSTEMROOT ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
        const script = `Start-Process -FilePath ${psQuote(shell)} -WindowStyle Normal -ArgumentList ${psQuote(`-NoLogo -NoProfile -NoExit -ExecutionPolicy Bypass -File "${file}"`)}`
        await launch(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")])
      }
    } catch (error) { await unlink(file).catch(() => {}); throw error }
    return { opened: true }
  }
  let pending = false
  async function desktopAction(action: "managed" | "mirror" | "browser", save: (file: string) => Promise<void>) {
    if (pending) throw new Error("Codex setup is already running.")
    if (!["darwin", "win32"].includes(platform)) throw new Error("Desktop setup is unavailable.")
    pending = true
    try {
      const environment = await options.getEnvironment()
      const cli = await executable("codex", environment)
      if (action === "browser") {
        if (!cli || (await status("codex", true)).state !== "signed-out") throw new Error("Recheck Codex sign-in first.")
        // Codex opens the system browser. Do not return OAuth output to the page.
        await exec(cli, ["login"], { env: environment, cwd: environment.HOME ?? environment.USERPROFILE ?? homedir(), timeout: 180_000, windowsHide: true })
          .catch(() => { throw new Error("Browser sign-in did not finish. Recheck or use terminal sign-in.") })
      } else {
        if (cli && (source(cli) !== "StillOn" || !(await status("codex", true)).managedUpdate || !options.reserve)) {
          throw new Error("Codex is already installed. Recheck the existing installation.")
        }
        const install = options.install ?? installCodex
        await install(options.dataDir, action === "mirror", async file => {
          const version = await runner(file, ["--version"], environment)
          if (version.code || version.stdout.trim() !== "codex-cli " + managedVersion ||
              (await runner(file, ["app-server", "--help"], environment)).code) {
            throw new Error("Codex verification failed. Your settings are unchanged.")
          }
          const current = await options.getEnvironment()
          if (current.CODEX_EXECUTABLE !== environment.CODEX_EXECUTABLE || (await executable("codex", current)) !== cli) {
            throw new Error("The Codex installation changed. Recheck before continuing.")
          }
          const release = cli ? await options.reserve!() : undefined
          try { await save(file) } finally { release?.() }
        })
      }
      return { completed: true }
    } finally { pending = false }
  }
  return { status, openTerminal, desktopAction, get busy() { return pending } }
}
