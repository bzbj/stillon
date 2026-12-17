import { execFileSync } from "node:child_process"
import path from "node:path"

let oem: string | undefined
function windowsCodePage() {
  if (oem !== undefined) return oem
  try {
    const reg = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe")
    const output = execFileSync(reg, ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage", "/v", "OEMCP"],
      { encoding: "ascii", windowsHide: true, timeout: 3000 })
    oem = output.match(/OEMCP\s+REG_SZ\s+(\d+)/i)?.[1] ?? ""
  } catch { oem = "" }
  return oem
}

// Bun emits UTF-8. Redirected schtasks errors can use the system OEM code page.
export function schedulerError(bytes: Buffer, codePage = windowsCodePage) {
  if (bytes[0] === 255 && bytes[1] === 254) return bytes.subarray(2).toString("utf16le")
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes) } catch {
    const page = codePage()
    const encoding: Record<string, string> = { "936": "gbk", "950": "big5", "932": "shift_jis", "949": "euc-kr" }
    try { return new TextDecoder(encoding[page] ?? ("windows-" + page)).decode(bytes) }
    catch { return bytes.toString("utf8") }
  }
}
