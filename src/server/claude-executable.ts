import { resolveLocalCli } from "./cli-environment"

interface ClaudeExecutableOptions {
  environment?: NodeJS.ProcessEnv
  homeDirectory?: string
  platform?: NodeJS.Platform
}

export function resolveClaudeCodeExecutable({
  environment = process.env,
  homeDirectory,
  platform = process.platform,
}: ClaudeExecutableOptions = {}): string | undefined {
  return resolveLocalCli("claude", environment, platform, homeDirectory)
}

export function getClaudeCliCommand(options: ClaudeExecutableOptions = {}) {
  return resolveClaudeCodeExecutable(options)
    ?? ((options.platform ?? process.platform) === "win32" ? "claude.cmd" : "claude")
}
