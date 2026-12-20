import { execFile } from "node:child_process"
import { promisify } from "node:util"
import path from "node:path"

const run = promisify(execFile)
// A forwarded connection can have a loopback address. Check the owner of
// the opposite socket too. Unsupported or ambiguous transports fail closed.
export async function browserSocket(client: number, server: number) {
  if (!Number.isInteger(client) || !Number.isInteger(server)) return false
  try {
    if (process.platform === "darwin") {
      const { stdout } = await run("/usr/sbin/lsof", ["-nP", "-iTCP:" + client, "-sTCP:ESTABLISHED", "-Fpcn"], { timeout: 4000 })
      const peer = stdout.split(/^p/m).filter(block => block.split("\n").includes(
        "n127.0.0.1:" + client + "->127.0.0.1:" + server))
      return peer.length === 1 && /^c(Google Chrome|Chromium|chrome-headless-shell|Microsoft Edge|Firefox|firefox|com\.apple\.WebKit\.Networking|Safari|Brave Browser|Arc)( Helper.*)?$/m.test(peer[0])
    }
    if (process.platform === "win32") {
      const exe = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      const command = `$ErrorActionPreference='Stop'; $c=Get-NetTCPConnection -State Established -LocalAddress 127.0.0.1 -LocalPort ${client} -RemoteAddress 127.0.0.1 -RemotePort ${server}; (Get-Process -Id $c.OwningProcess).ProcessName`
      const { stdout } = await run(exe, ["-NoProfile", "-NonInteractive", "-Command", command], { timeout: 8000, windowsHide: true })
      return /^(chrome|msedge|firefox|brave|arc)$/i.test(stdout.trim())
    }
  } catch { return false }
  return false
}

export function directRequest(req: Request, kind: string, peer: string | undefined, port: number) {
  const host = "127.0.0.1:" + port
  return kind === "local" && peer === "127.0.0.1" && req.method === "POST" &&
    req.headers.get("host") === host && req.headers.get("origin") === "http://" + host &&
    req.headers.get("sec-fetch-site") === "same-origin" && req.headers.get("x-stillon-storage") === "1" &&
    !Array.from(req.headers.keys()).some(key => /forwarded|^via$|^x-real-ip$|^proxy-|^x-original-/i.test(key))
}
