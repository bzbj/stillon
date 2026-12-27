import { createHash, randomUUID } from "node:crypto"
import { link, open, realpath, unlink } from "node:fs/promises"
import { createReadStream } from "node:fs"
import path from "node:path"

// Activity is persisted. Never include a fileRef, query, absolute path, or a
// remote error body in a failure summary.
export class FileToolError extends Error {
  constructor(readonly stage: "authorization" | "list" | "reference" | "source" | "transfer" | "verification" | "save",
    readonly code: string, hint = "") {
    super([stage, code, hint].filter(Boolean).join(" · "))
  }
}

export function fileReadError(download: boolean, error: unknown) {
  if (error instanceof FileToolError) return error
  const code = error instanceof Error ? error.message : ""
  switch (code) {
    case "INVALID_REFERENCE":
    case "EXPIRED_REFERENCE":
      return new FileToolError("reference", code, "Run list_files again and use the exact fileRef from the same workspace.")
    case "ACCESS_REVOKED":
    case "ACCESS_EXPIRED":
    case "COLLABORATION_EXPIRED":
    case "Delegation ended":
    case "Workspace access expired":
      return new FileToolError("authorization", "ACCESS_EXPIRED")
    case "DEVICE_CONNECTION_LIMIT":
    case "CONNECTION_LIMIT":
    case "GLOBAL_CONNECTION_LIMIT":
    case "CONNECTION_UNAVAILABLE":
    case "HOST_OFFLINE":
    case "NOT_BOUND":
    case "SERVICE_UNAVAILABLE":
    case "CLIENT_UPDATE_REQUIRED":
    case "WORKSPACE_READ_UNAVAILABLE":
    case "INVALID_QUERY":
    case "DIRECTORY_UNAVAILABLE":
    case "INVALID_DIRECTORY":
    case "FILE_UNAVAILABLE":
    case "WORKSPACE_NOT_FOUND":
      return new FileToolError(download ? "source" : "list", code)
    default:
      return new FileToolError(download ? "source" : "list",
        error instanceof Error && error.name === "TimeoutError" ? "REQUEST_TIMEOUT" : "READ_UNAVAILABLE")
  }
}

export async function saveWorkspaceFile(
  response: Response, root: string, name: string, expected: string | undefined, valid: () => boolean,
) {
  const size = response.headers.get("x-stillon-file-size") ?? response.headers.get("content-length")
  if (!response.ok || !response.body || !response.headers.get("content-disposition")?.startsWith("attachment;") ||
      !size || !/^\d+$/.test(size) || !Number.isSafeInteger(Number(size))) {
    await response.body?.cancel().catch(() => {})
    throw new FileToolError("transfer", "INVALID_ATTACHMENT")
  }
  const directory = await realpath(root).catch(async () => {
    await response.body?.cancel().catch(() => {})
    throw new FileToolError("save", "DESTINATION_UNAVAILABLE")
  })
  const expectedBytes = Number(size)
  const temp = path.join(directory, ".stillon-" + randomUUID())
  const hash = createHash("sha256")
  const reader = response.body.getReader()
  let bytes = 0
  let created = false
  try {
    // Keep stream failures separate from destination writes. Read with the
    // web reader directly so an aborted relay cannot escape via a stream event.
    const file = await open(temp, "wx", 0o600)
    created = true
    try {
      while (true) {
        const { done, value } = await reader.read().catch((error: unknown) => {
          throw new FileToolError("transfer", error instanceof Error && error.name === "TimeoutError"
            ? "TRANSFER_TIMEOUT" : "STREAM_INTERRUPTED")
        })
        if (done) break
        bytes += value.byteLength
        if (bytes > expectedBytes) throw new FileToolError("transfer", "SIZE_MISMATCH")
        hash.update(value)
        await file.writeFile(value)
      }
    } finally {
      await file.close()
    }
    if (bytes !== expectedBytes) throw new FileToolError("transfer", "SIZE_MISMATCH")
    const sha256 = hash.digest("hex")
    const check = createHash("sha256")
    for await (const chunk of createReadStream(temp)) check.update(chunk)
    if (sha256 !== check.digest("hex") || (expected && sha256 !== expected.toLowerCase()))
      throw new FileToolError("verification", "HASH_MISMATCH")
    if (!valid()) throw new FileToolError("authorization", "ACCESS_EXPIRED")
    // Publish atomically without replacing an existing destination, even on concurrent retries.
    await link(temp, path.join(directory, name))
    return { path: name, bytes, sha256 }
  } catch (error) {
    if (error instanceof FileToolError) throw error
    throw new FileToolError("save", (error as NodeJS.ErrnoException).code === "EEXIST" ? "DESTINATION_EXISTS" : "SAVE_FAILED")
  } finally {
    await reader.cancel().catch(() => {})
    if (created) await unlink(temp).catch(() => {})
  }
}
