import { test, expect } from "bun:test"
import { mkdtemp, rm, symlink, unlink } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { geminiAttachments } from "./gemini-media"
import { persistProjectUpload } from "./uploads"
import { geminiListing } from "../shared/gemini-models"

test("Gemini accepts verified native media and refuses forged paths and changed uploads", async () => {
  const localPath = await mkdtemp(path.join(tmpdir(), "gemini-media-"))
  try {
    const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR0sAAAAASUVORK5CYII=", "base64")
    const upload = await persistProjectUpload({ localPath, projectId: "project", fileName: "图.png", bytes })
    const text = await persistProjectUpload({ localPath, projectId: "project", fileName: "a.txt", bytes: Buffer.from("hello") })
    const { media, other } = await geminiAttachments(localPath, [text, upload, upload])
    const mixture = [upload]
    for (const file of ["public/chat-sounds/Ping.mp3", "test-fixtures/preview-files/sample.pdf"]) {
      mixture.push(await persistProjectUpload({ localPath, projectId: "project", fileName: path.basename(file),
        bytes: await Bun.file(path.resolve(import.meta.dir, "../..", file)).bytes() }))
    }
    expect((await geminiAttachments(localPath, mixture)).media.map(m => m.mimeType)).toEqual(["image/png", "audio/mpeg", "application/pdf"])
    expect(other).toEqual([text])
    expect(media).toHaveLength(2)
    expect(media[0]).toMatchObject({ type: "image", mimeType: "image/png", data: bytes.toString("base64") })
    await expect(geminiAttachments(localPath, [{ ...upload, absolutePath: text.absolutePath }])).rejects.toThrow()
    await expect(geminiAttachments(localPath, [{ ...upload, size: 10 }])).rejects.toThrow()
    await expect(geminiAttachments(localPath, [{ ...upload, relativePath: "../outside" }])).rejects.toThrow()
    if (process.platform !== "win32") {
      await unlink(upload.absolutePath)
      await symlink(text.absolutePath, upload.absolutePath)
      await expect(geminiAttachments(localPath, [upload])).rejects.toThrow()
    }
  } finally { await rm(localPath, { recursive: true, force: true }) }
})

test("ACP model selectors support grouped options and ignore other settings", () => {
  expect(geminiListing({ configOptions: [
    { type: "select", id: "mode", options: [{ name: "Plan", value: "plan" }] },
    { type: "select", id: "engine", category: "model", options: [{ options: [{ value: "fast", name: "Fast" }] }] },
  ] })).toEqual({ configId: "engine", models: [{ id: "fast", label: "Fast" }] })
})
