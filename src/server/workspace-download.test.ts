import { expect, test } from "bun:test"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { saveWorkspaceFile } from "./workspace-download"

test("failed transfers discard partial files, and only one concurrent publisher wins", async () => {
  const root = await mkdtemp(join(tmpdir(), "stillon-download-"))
  const name = "数据.一.txt"
  const attachment = (size: string, data = "abc") => new Response(data, { headers: {
    "content-disposition": "attachment; filename=download", "x-stillon-file-size": size,
  } })
  const save = (response: Response, valid = true) => saveWorkspaceFile(response, root, name, undefined, () => valid)
  try {
    await expect(save(Response.json({}))).rejects.toThrow("INVALID_ATTACHMENT")
    await expect(save(attachment("invalid"))).rejects.toThrow("INVALID_ATTACHMENT")
    await expect(save(attachment("4"))).rejects.toThrow("SIZE_MISMATCH")
    await expect(save(attachment("2"))).rejects.toThrow("SIZE_MISMATCH")
    const failed = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new Uint8Array([1])) },
      pull(c) { c.error(Error("private test detail")) },
    })
    await expect(save(new Response(failed, { headers: attachment("3").headers }))).rejects.toThrow("STREAM_INTERRUPTED")
    await expect(save(attachment("3"), false)).rejects.toThrow("ACCESS_EXPIRED")
    expect(await readdir(root)).toEqual([])
    const results = await Promise.allSettled(["abc", "def"].map(data => save(attachment("3", data))))
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1)
    const failure = results.find(r => r.status === "rejected")!
    expect(failure.reason.message).toBe("save · DESTINATION_EXISTS")
    expect(await readdir(root)).toEqual([name])
    expect(["abc", "def"]).toContain(await readFile(join(root, name), "utf8"))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
