import path from "node:path"

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`

/** Launch the documented CLI, including Desktop's public Windows shim. */
export function cliCommand(executable: string, args: string[], environment: NodeJS.ProcessEnv, platform = process.platform) {
  if (platform === "win32" && /\.(cmd|bat|ps1)$/iu.test(executable)) {
    const script = `& ${[executable, ...args].map(quote).join(" ")}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`
    return {
      command: path.win32.join(environment.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    }
  }
  return { command: executable, args }
}
