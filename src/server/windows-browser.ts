import path from "node:path"
import { dlopen } from "bun:ffi"

// MIB_TCPTABLE_OWNER_PID starts with a DWORD count. Each IPv4 row has
// six DWORDs. Addresses and ports are in network byte order.
export function loopbackOwner(table: Buffer, client: number, server: number) {
  if (table.length < 4) return
  const count = table.readUInt32LE()
  if (count > Math.floor((table.length - 4) / 24)) return
  let owner: number | undefined
  for (let i = 4; i < 4 + count * 24; i += 24) {
    if (table.readUInt32LE(i) !== 5 || // MIB_TCP_STATE_ESTAB
        table.readUInt32BE(i + 4) !== 0x7f000001 || table.readUInt16BE(i + 8) !== client ||
        table.readUInt32BE(i + 12) !== 0x7f000001 || table.readUInt16BE(i + 16) !== server) continue
    if (owner !== undefined) return
    owner = table.readUInt32LE(i + 20)
  }
  return owner
}

function loadWindows() {
  const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32")
  const ip = dlopen(path.join(system, "iphlpapi.dll"), {
    GetExtendedTcpTable: { args: ["ptr","ptr","i32","u32","i32","u32"], returns: "u32" },
  })
  const kernel = dlopen(path.join(system, "kernel32.dll"), {
    OpenProcess: { args: ["u32","i32","u32"], returns: "u64" },
    QueryFullProcessImageNameW: { args: ["u64","u32","ptr","ptr"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  })
  return { ip, kernel }
}

// Cache library bindings only. Ports and PIDs can be reused between requests.
let bindings: ReturnType<typeof loadWindows> | undefined
export function windowsPeerName(client: number, server: number) {
  const { ip, kernel } = bindings ??= loadWindows()
  const size = new Uint32Array([16384])
  for (let attempt = 0; attempt < 3 && size[0] <= 16 * 1024 * 1024; attempt++) {
    const table = Buffer.alloc(size[0])
    // AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS
    const code = ip.symbols.GetExtendedTcpTable(table, size, 0, 2, 4, 0)
    if (code === 122) continue // ERROR_INSUFFICIENT_BUFFER
    if (code !== 0) return
    const pid = loopbackOwner(table.subarray(0, size[0]), client, server)
    if (!pid) return
    const handle = kernel.symbols.OpenProcess(0x1000, 0, pid) // PROCESS_QUERY_LIMITED_INFORMATION
    if (!handle) return
    try {
      const length = new Uint32Array([32768])
      const image = Buffer.alloc(length[0] * 2)
      if (!kernel.symbols.QueryFullProcessImageNameW(handle, 0, image, length)) return
      return path.win32.basename(image.toString("utf16le", 0, length[0] * 2))
    } finally {
      kernel.symbols.CloseHandle(handle)
    }
  }
}
