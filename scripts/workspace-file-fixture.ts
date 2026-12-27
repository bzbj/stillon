// Run the same transfer checks against a loopback tool turn and an authenticated
// remote turn. Both roots must be disposable fixture workspaces.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { unzipSync, zipSync } from "fflate"

const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")
function sample(seed: number) {
  const bytes = Buffer.alloc(4_700_000)
  // Incompressible prefix and zero padding make a repeatable ~6.9 MB archive.
  for (let i = 0; i < 3_445_000; i++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    bytes[i] = seed & 255
  }
  return bytes
}

export async function verifyWorkspaceFiles(source: string, destination: string,
  call: (name: "list_files" | "download_file", args: object) => Promise<any>) {
  const parent = "样本.目录", directory = parent + "/二级 交付"
  const first = "示例.甲.v1.2.bin", second = "示例.乙.v2.3.bin", archive = "合成.归档.12.27.zip"
  const files = { [first]: sample(1), [second]: sample(2) }
  const zip = zipSync(files, { level: 1, mtime: new Date(2026, 0, 1) })
  assert.ok(zip.length > 6_800_000 && zip.length < 7_000_000)
  await mkdir(path.join(source, directory), { recursive: true })
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(source, directory, name), bytes)
  await writeFile(path.join(source, archive), zip)
  for (let n = 0; n < 32; n++) await writeFile(path.join(source, directory, "page." + n + ".txt"), "")
  const list = (args: object) => call("list_files", args)
  const root = await list({ path: ".", query: parent })
  assert.equal(root.path, "")
  assert.equal(root.entries[0].path, parent)
  assert.equal(root.entries[0].fileRef, undefined)
  const child = await list({ path: ".\\" + parent + "\\" })
  assert.equal(child.entries[0].path, directory)
  assert.deepEqual((await list({ query: first })).entries, [])
  assert.deepEqual((await list({ view: "outputs", query: first })).items, [])
  const page = await list({ path: directory, query: "PAGE." })
  assert.equal(page.entries.length, 30)
  assert.equal(page.nextOffset, 30)
  const next = await list({ path: directory, query: "PAGE.", offset: page.nextOffset })
  assert.deepEqual(next.entries.map((e: any) => e.name), ["page.30.txt", "page.31.txt"])
  assert.equal(next.nextOffset, null)
  const result = await list({ path: directory.replace("/", "\\"), query: ".BIN" })
  assert.equal(result.path, directory)
  assert.equal(result.entries.length, 2)
  const entry = (await list({ query: archive })).entries[0]
  const download = (fileRef: string, name: string, sha256?: string) => call("download_file", { fileRef, name, sha256 })
  await assert.rejects(download(directory + "/" + first, first), /INVALID_REFERENCE/)
  await assert.rejects(download(entry.fileRef + "x", archive), /INVALID_REFERENCE/)
  await assert.rejects(download(entry.fileRef, archive, "0".repeat(64)), /HASH_MISMATCH/)
  assert.equal(await Bun.file(path.join(destination, archive)).exists(), false)
  const receipts = []
  for (const [name, bytes] of Object.entries({ ...files, [archive]: zip })) {
    const item = name === archive ? entry : result.entries.find((e: any) => e.name === name)
    assert.equal(item.path, name === archive ? name : directory + "/" + name)
    const sha256 = digest(bytes)
    const receipt = await download(item.fileRef, name, sha256)
    assert.deepEqual(receipt, { path: name, bytes: bytes.length, sha256 })
    assert.equal(digest(await readFile(path.join(destination, name))), sha256)
    receipts.push(receipt)
  }
  await assert.rejects(download(entry.fileRef, archive), /DESTINATION_EXISTS/)
  await assert.rejects(download(entry.fileRef, first), /DESTINATION_EXISTS/)
  assert.equal(digest(await readFile(path.join(destination, first))), digest(files[first]))
  const extracted = unzipSync(await readFile(path.join(destination, archive)))
  assert.equal(Object.keys(extracted).length, 2)
  for (const [name, bytes] of Object.entries(files)) assert.equal(digest(extracted[name]!), digest(bytes))
  assert.ok(!(await readdir(destination)).some(name => name.startsWith(".stillon-")))
  return receipts
}
