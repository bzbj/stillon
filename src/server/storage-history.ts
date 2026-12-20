import path from "node:path"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import { lstat, open, rename, statfs, unlink } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import type { TranscriptEntry } from "../shared/types"

// One independently readable record per line keeps reverse pagination and append intact.
export function readHistoryRecord(text: string): TranscriptEntry {
  const value = JSON.parse(text)
  if (typeof value?.stillonDeflateV1 !== "string" || Object.keys(value).length !== 1) return value
  return JSON.parse(inflateRawSync(Buffer.from(value.stillonDeflateV1, "base64"), {
    maxOutputLength: 4 * 1024 * 1024,
  }).toString())
}

export function packRecord(line: string) {
  if (line.length < 256 || Buffer.byteLength(line) > 4 * 1024 * 1024) return line
  const row = JSON.parse(line)
  if (!row || typeof row !== "object" || "stillonDeflateV1" in row) return line
  const bytes = Buffer.from(line)
  const packed = deflateRawSync(bytes, { level: 3 })
  const encoded = JSON.stringify({ stillonDeflateV1: packed.toString("base64") })
  return encoded.length < bytes.length && inflateRawSync(packed).equals(bytes) ? encoded : line
}

export async function optimizeHistory(file: string, commit: (replace: () => Promise<number>) => Promise<number>, preview: boolean, busy = () => false) {
  const before = await lstat(file, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size > 128n * 1024n * 1024n) return 0
  if (!preview) {
    const space = await statfs(path.dirname(file), { bigint: true })
    if (space.bavail * space.bsize < before.size + 64n * 1024n * 1024n || busy()) return 0
  }
  const temp = file + "." + randomUUID() + ".tmp"
  const target = preview ? null : await open(temp, "wx", 0o600)
  try {
    let size = 0, batch = "", pending = ""
    const decoder = new TextDecoder("utf-8", { fatal: true })
    for await (const chunk of Bun.file(file).stream()) {
      if (busy()) return 0
      const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n")
      pending = lines.pop()!
      for (const line of lines) batch += packRecord(line) + "\n"
      size += Buffer.byteLength(batch)
      if (target) await target.writeFile(batch)
      batch = ""
      await Bun.sleep(1)
    }
    if (pending || decoder.decode() || size >= before.size) return 0
    const saved = Number(before.size) - size
    if (!target) return saved
    if (busy()) return 0
    await target.sync()
    await target.close()
    return await commit(async () => {
      const now = await lstat(file, { bigint: true })
      if (now.ino !== before.ino || now.dev !== before.dev || now.ctimeNs !== before.ctimeNs ||
          now.size !== before.size || (await lstat(temp)).size !== size) return 0
      if (busy()) return 0
      await rename(temp, file)
      return saved
    })
  } finally {
    if (target) {
      await target.close()
      await unlink(temp).catch(() => {})
    }
  }
}
