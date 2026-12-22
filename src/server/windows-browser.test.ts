import { expect, test } from "bun:test"
import path from "node:path"
import { loopbackOwner, netstatOwner, windowsPeerName } from "./windows-browser"

test("only a unique established client socket on both loopback endpoints qualifies", () => {
  const table = Buffer.alloc(52)
  table.writeUInt32LE(2)
  for (const offset of [4, 28]) {
    table.writeUInt32LE(5, offset)
    table.writeUInt32BE(0x7f000001, offset + 4)
    table.writeUInt16BE(offset === 4 ? 50001 : 50002, offset + 8)
    table.writeUInt32BE(0x7f000001, offset + 12)
    table.writeUInt16BE(3210, offset + 16)
    table.writeUInt32LE(offset, offset + 20)
  }
  expect(loopbackOwner(table, 50002, 3210)).toBe(28)
  expect(loopbackOwner(table, 50002, 3211)).toBeUndefined()
  expect(loopbackOwner(table.subarray(0, 51), 50001, 3210)).toBeUndefined()
  table.writeUInt16BE(50002, 12)
  expect(loopbackOwner(table, 50002, 3210)).toBeUndefined()
  table.writeUInt32LE(6, 4)
  expect(loopbackOwner(table, 50002, 3210)).toBe(28)
  for (const field of [32, 40]) {
    table[field] = 10
    expect(loopbackOwner(table, 50002, 3210)).toBeUndefined()
    table[field] = 127
  }
})

test.skipIf(process.platform !== "win32")("Windows resolves a live loopback client image", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req, listener) {
      return new Response(await windowsPeerName(listener.requestIP(req)!.port, listener.port!))
    },
  })
  try {
    const res = await fetch(server.url)
    expect((await res.text()).toLowerCase()).toBe(path.basename(process.execPath).toLowerCase())
  } finally {
    server.stop(true)
  }
})

test("ARM64 accepts only an unambiguous established IPv4 owner", () => {
  const row = "  TCP    127.0.0.1:50100   127.0.0.1:3210   ESTABLISHED   1720"
  const read = (text: string) => netstatOwner(text, 50100, 3210)
  expect(read(row)).toBe("1720")
  expect(read(row + "\r\n" + row)).toBeUndefined()
  for (const value of ["127.0.0.1", "50100", "3210", "ESTABLISHED", "1720"])
    expect(read(row.replace(value, "0"))).toBeUndefined()
})
