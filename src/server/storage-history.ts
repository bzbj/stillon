import { atomicJson, json } from "./updater/files"
import path from "node:path"
import { shortage } from "./distribution/storage-preflight"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import { lstat, open, rename, unlink } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import type { TranscriptEntry } from "../shared/types"

// Keep access time separate from chat ordering and transcript revisions.
type HistoryState = { openedAt: number, packed: boolean }

export async function historyState(file: string) {
  try {
    const state = await json<HistoryState>(file + ".access")
    if (!Number.isFinite(state.openedAt) || typeof state.packed !== "boolean") throw Error("Invalid history state")
    return state
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return undefined
  }
}

export function setHistoryState(file: string, state: HistoryState) {
  return atomicJson(file + ".access", state)
}

// Older versions wrote no access metadata. A packed line can follow
// plain records, and a later append or rename can make the chat look new.
export async function hasPackedHistory(file: string) {
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > 128 * 1024 * 1024) return false
  const marker = Buffer.from('{"stillonDeflateV1":"')
  let tail = Buffer.alloc(0)
  for await (const chunk of Bun.file(file).stream()) {
    const bytes = Buffer.concat([tail, chunk])
    if (bytes.includes(marker)) return true
    tail = Buffer.from(bytes.subarray(1 - marker.length))
  }
  return false
}

function unpackRecord(line: string) {
  if (!line.includes("stillonDeflateV1")) return line
  const value = JSON.parse(line)
  if (typeof value?.stillonDeflateV1 !== "string" || Object.keys(value).length !== 1) return line
  const raw = inflateRawSync(Buffer.from(value.stillonDeflateV1, "base64"), { maxOutputLength: 4 * 1024 * 1024 })
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(raw)
  if (decoded.includes("\n")) throw Error("Invalid transcript line")
  JSON.parse(decoded)
  return decoded
}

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

export async function optimizeHistory(file: string, commit: (replace: () => Promise<number>) => Promise<number>, preview: boolean, busy = () => false, restore = false) {
  const before = await lstat(file, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size > 128n * 1024n * 1024n) return 0
  if (!preview) {
    if (await shortage(path.dirname(file), (restore ? 128 * 1024 * 1024 : Number(before.size)) + 64 * 1024 * 1024) || busy()) return 0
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
      for (const line of lines) {
        batch += (restore ? unpackRecord(line) : packRecord(line)) + "\n"
      }
      size += Buffer.byteLength(batch)
      if (size > 128 * 1024 * 1024) return 0
      if (target) await target.writeFile(batch)
      batch = ""
      await Bun.sleep(1)
    }
    if (pending || decoder.decode() || (restore ? size <= before.size : size >= before.size)) return 0
    const saved = Math.abs(Number(before.size) - size)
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
