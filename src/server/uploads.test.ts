import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { deleteProjectUpload, inferAttachmentContentType, persistProjectUpload } from "./uploads"
import { getProjectUploadDir } from "./paths"
import { persistUploadedFiles, startStillOnServer } from "./server"

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yF9sAAAAASUVORK5CYII="

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function startIsolatedServer(options: {
  port: number
  strictPort?: boolean
  maxUploadSizeBytes?: number
}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "stillon-server-data-"))
  tempDirs.push(dataDir)
  return startStillOnServer({
    dataDir,
    port: options.port,
    strictPort: options.strictPort ?? true,
    uploadLimits: options.maxUploadSizeBytes
      ? { maxUploadSizeBytes: options.maxUploadSizeBytes }
      : undefined,
  })
}

describe("uploads", () => {
  test("preserves distinct Chinese stems and CSV extensions across uploads and downloads", async () => {
    const localPath = await mkdtemp(path.join(tmpdir(), "stillon-quotes-"))
    tempDirs.push(localPath)
    const server = await startIsolatedServer({ port: 0 })
    try {
      const project = await server.store.openProject(localPath, "Quotes")
      for (const [index, fileName] of ["甲方报价.csv", "乙方报价.csv", "甲方报价.csv"].entries()) {
        const bytes = new TextEncoder().encode("price," + index)
        const file = await persistProjectUpload({ projectId: project.id, localPath, fileName, bytes })
        const stored = ["甲方报价.csv", "乙方报价.csv", "甲方报价-1.csv"][index]!
        expect(file.relativePath).toBe("./.stillon/uploads/" + stored)
        const url = "http://127.0.0.1:" + server.port + file.contentUrl + "?download=1"
        const res = await fetch(url)
        expect(res.status).toBe(200)
        expect(res.headers.get("content-type")).toContain("text/csv")
        expect(res.headers.get("content-disposition")).toContain(encodeURIComponent(stored))
        expect(await res.text()).toBe("price," + index)
      }
    } finally {
      await server.stop()
    }
  })

  test("keeps sanitized upload names inside the upload directory and within byte limits", async () => {
    const localPath = await mkdtemp(path.join(tmpdir(), "stillon-names-"))
    tempDirs.push(localPath)
    for (const fileName of ["报价".repeat(90) + ".csv", "../附件.csv", "C:\\temp\\CON.csv", "📎.csv"]) {
      const file = await persistProjectUpload({ projectId: "test", localPath, fileName, bytes: Buffer.from("test") })
      expect(path.dirname(file.absolutePath)).toBe(getProjectUploadDir(localPath))
      const name = path.basename(file.absolutePath)
      expect(Buffer.byteLength(name)).toBeLessThan(256)
      expect(name).not.toMatch(/^\.|^CON\./i)
      expect(path.extname(name)).toBe(".csv")
    }
  })

  test("stores uploads in .stillon/uploads and keeps duplicate filenames", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-upload-test-"))
    tempDirs.push(projectDir)

    const first = await persistProjectUpload({
      projectId: "project-1",
      localPath: projectDir,
      fileName: "notes.txt",
      bytes: new TextEncoder().encode("hello"),
      fallbackMimeType: "text/plain",
    })
    const second = await persistProjectUpload({
      projectId: "project-1",
      localPath: projectDir,
      fileName: "notes.txt",
      bytes: new TextEncoder().encode("world"),
      fallbackMimeType: "text/plain",
    })

    expect(first.absolutePath).toBe(path.join(projectDir, ".stillon/uploads/notes.txt"))
    expect(first.relativePath).toBe("./.stillon/uploads/notes.txt")
    expect(first.contentUrl).toBe("/api/projects/project-1/uploads/notes.txt/content")
    expect(second.absolutePath).toBe(path.join(projectDir, ".stillon/uploads/notes-1.txt"))
    expect(second.relativePath).toBe("./.stillon/uploads/notes-1.txt")
    expect(second.contentUrl).toBe("/api/projects/project-1/uploads/notes-1.txt/content")
    expect(await Bun.file(path.join(projectDir, ".stillon/uploads/notes.txt")).text()).toBe("hello")
    expect(await Bun.file(path.join(projectDir, ".stillon/uploads/notes-1.txt")).text()).toBe("world")
  })

  test("stores concurrent same-name uploads without overwriting existing content", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-upload-concurrent-"))
    tempDirs.push(projectDir)

    const attachments = await Promise.all([
      persistProjectUpload({
        projectId: "project-1",
        localPath: projectDir,
        fileName: "notes.txt",
        bytes: new TextEncoder().encode("first"),
        fallbackMimeType: "text/plain",
      }),
      persistProjectUpload({
        projectId: "project-1",
        localPath: projectDir,
        fileName: "notes.txt",
        bytes: new TextEncoder().encode("second"),
        fallbackMimeType: "text/plain",
      }),
      persistProjectUpload({
        projectId: "project-1",
        localPath: projectDir,
        fileName: "notes.txt",
        bytes: new TextEncoder().encode("third"),
        fallbackMimeType: "text/plain",
      }),
    ])

    const storedNames = attachments.map((attachment) => path.basename(attachment.absolutePath)).sort()
    expect(storedNames).toEqual(["notes-1.txt", "notes-2.txt", "notes.txt"])

    const contents = await Promise.all(attachments.map((attachment) => Bun.file(attachment.absolutePath).text()))
    expect(new Set(contents)).toEqual(new Set(["first", "second", "third"]))
  })

  test("detects image uploads and returns absolute plus project-relative paths", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-upload-image-"))
    tempDirs.push(projectDir)

    const attachment = await persistProjectUpload({
      projectId: "project-2",
      localPath: projectDir,
      fileName: "pixel.png",
      bytes: Buffer.from(PNG_BASE64, "base64"),
    })

    expect(attachment.kind).toBe("image")
    expect(attachment.mimeType).toBe("image/png")
    expect(getProjectUploadDir(projectDir)).toBe(path.join(projectDir, ".stillon", "uploads"))
    expect(attachment.absolutePath).toBe(path.join(projectDir, ".stillon/uploads/pixel.png"))
    expect(attachment.relativePath).toBe("./.stillon/uploads/pixel.png")
    expect(attachment.contentUrl).toBe("/api/projects/project-2/uploads/pixel.png/content")
  })

  test("serves uploaded attachment content through the project content URL", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-project-"))
    tempDirs.push(projectDir)

    const server = await startIsolatedServer({ port: 4310 })

    try {
      const project = await server.store.openProject(projectDir, "Project")
      const attachment = await persistProjectUpload({
        projectId: project.id,
        localPath: projectDir,
        fileName: "hello.txt",
        bytes: new TextEncoder().encode("hello from upload"),
        fallbackMimeType: "text/plain",
      })

      const response = await fetch(`http://localhost:${server.port}${attachment.contentUrl}`)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
      expect(await response.text()).toBe("hello from upload")
    } finally {
      await server.stop()
    }
  })

  test("serves TypeScript uploads as text content", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-project-typescript-"))
    tempDirs.push(projectDir)

    const server = await startIsolatedServer({ port: 4314 })

    try {
      const project = await server.store.openProject(projectDir, "Project")
      const attachment = await persistProjectUpload({
        projectId: project.id,
        localPath: projectDir,
        fileName: "main.ts",
        bytes: new TextEncoder().encode("export const value = 1\n"),
        fallbackMimeType: "video/mp2t",
      })

      const response = await fetch(`http://localhost:${server.port}${attachment.contentUrl}`)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
      expect(await response.text()).toContain("export const value = 1")
    } finally {
      await server.stop()
    }
  })

  test("rejects non-GET requests for attachment content", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-project-content-method-"))
    tempDirs.push(projectDir)

    const server = await startIsolatedServer({ port: 4312 })

    try {
      const project = await server.store.openProject(projectDir, "Project")
      const attachment = await persistProjectUpload({
        projectId: project.id,
        localPath: projectDir,
        fileName: "hello.txt",
        bytes: new TextEncoder().encode("hello from upload"),
        fallbackMimeType: "text/plain",
      })

      const response = await fetch(`http://localhost:${server.port}${attachment.contentUrl}`, { method: "POST", headers: { Origin: `http://localhost:${server.port}` } })
      expect(response.status).toBe(405)
      expect(response.headers.get("allow")).toBe("GET")
    } finally {
      await server.stop()
    }
  })

  test("rejects oversized uploads before reading them into memory", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-project-oversize-"))
    tempDirs.push(projectDir)

    const maxUploadSizeBytes = 1024 * 1024
    const server = await startIsolatedServer({ port: 4313, maxUploadSizeBytes })

    try {
      const project = await server.store.openProject(projectDir, "Project")
      const formData = new FormData()
      formData.append("files", new File([new Uint8Array(maxUploadSizeBytes + 1)], "big.bin", { type: "application/octet-stream" }))

      const response = await fetch(`http://localhost:${server.port}/api/projects/${project.id}/uploads`, {
        method: "POST",
        body: formData,
        headers: { Origin: `http://localhost:${server.port}` },
      })

      expect(response.status).toBe(413)
      expect(await response.json()).toEqual({
        error: "File \"big.bin\" exceeds the 1 MB limit.",
      })
    } finally {
      await server.stop()
    }
  })

  test("rejects batches whose combined size exceeds the upload limit", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-project-batch-oversize-"))
    tempDirs.push(projectDir)

    const maxUploadSizeBytes = 1024 * 1024
    const server = await startIsolatedServer({ port: 4315, maxUploadSizeBytes })

    try {
      const project = await server.store.openProject(projectDir, "Project")
      const formData = new FormData()
      const halfLimitPlusOne = new Uint8Array(maxUploadSizeBytes / 2 + 1)
      formData.append("files", new File([halfLimitPlusOne], "first.bin", { type: "application/octet-stream" }))
      formData.append("files", new File([halfLimitPlusOne], "second.bin", { type: "application/octet-stream" }))

      const response = await fetch(`http://localhost:${server.port}/api/projects/${project.id}/uploads`, {
        method: "POST",
        body: formData,
        headers: { Origin: `http://localhost:${server.port}` },
      })

      expect(response.status).toBe(413)
      expect(await response.json()).toEqual({
        error: "Combined uploads exceed the 1 MB limit.",
      })
    } finally {
      await server.stop()
    }
  })

  test("cleans up already-persisted files when a later file in the batch fails", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-project-cleanup-"))
    tempDirs.push(projectDir)

    const files = [
      new File(["first"], "first.txt", { type: "text/plain" }),
      new File(["second"], "second.txt", { type: "text/plain" }),
    ]

    await expect(
      persistUploadedFiles({
        projectId: "project-4",
        localPath: projectDir,
        files,
        persistUpload: async (args) => {
          if (args.fileName === "second.txt") {
            throw new Error("disk full")
          }

          return persistProjectUpload(args)
        },
      })
    ).rejects.toThrow("disk full")

    expect(await Bun.file(path.join(projectDir, ".stillon/uploads/first.txt")).exists()).toBe(false)
    expect(await Bun.file(path.join(projectDir, ".stillon/uploads/second.txt")).exists()).toBe(false)
  })

  test("deletes uploaded attachments from the project uploads directory", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-upload-delete-"))
    tempDirs.push(projectDir)

    const attachment = await persistProjectUpload({
      projectId: "project-3",
      localPath: projectDir,
      fileName: "delete-me.txt",
      bytes: new TextEncoder().encode("bye"),
      fallbackMimeType: "text/plain",
    })

    const deleted = await deleteProjectUpload({
      localPath: projectDir,
      storedName: "delete-me.txt",
    })

    expect(deleted).toBe(true)
    expect(await Bun.file(attachment.absolutePath).exists()).toBe(false)
  })

  test("deletes uploaded attachment content through the project delete URL", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "stillon-project-delete-"))
    tempDirs.push(projectDir)

    const server = await startIsolatedServer({ port: 4311 })

    try {
      const project = await server.store.openProject(projectDir, "Project")
      const attachment = await persistProjectUpload({
        projectId: project.id,
        localPath: projectDir,
        fileName: "bye.txt",
        bytes: new TextEncoder().encode("delete over http"),
        fallbackMimeType: "text/plain",
      })

      const deleteUrl = `http://localhost:${server.port}${attachment.contentUrl.replace(/\/content$/, "")}`
      const response = await fetch(deleteUrl, { method: "DELETE", headers: { Origin: `http://localhost:${server.port}` } })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      expect(await Bun.file(attachment.absolutePath).exists()).toBe(false)
    } finally {
      await server.stop()
    }
  })

  test("infers text-friendly content types for previewable source files", () => {
    expect(inferAttachmentContentType("notes.txt")).toBe("text/plain; charset=utf-8")
    expect(inferAttachmentContentType("README.md")).toBe("text/markdown; charset=utf-8")
    expect(inferAttachmentContentType("main.ts", "video/mp2t")).toBe("text/plain; charset=utf-8")
    expect(inferAttachmentContentType("archive.zip", "application/zip")).toBe("application/zip")
  })
})
