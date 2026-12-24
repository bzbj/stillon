import { GEMINI_MEDIA_LIMIT, isGeminiMedia } from "../shared/gemini-models"
import { open, realpath } from "node:fs/promises"
import { constants } from "node:fs"
import path from "node:path"
import { fileTypeFromBuffer } from "file-type"
import type { ChatAttachment } from "../shared/types"
import { getProjectUploadDir } from "./paths"

export type GeminiMedia = { type: "image" | "audio" | "resource"; name?: string; mimeType: string; data: string }
const images = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"])
const audio = new Set(["audio/wav", "audio/mpeg", "audio/ogg", "audio/flac", "audio/aac", "audio/mp4", "audio/x-m4a"])
const resources = new Set(["application/pdf", "video/mp4", "video/webm", "video/quicktime"])

/** Only read regular uploads from this project. Never open a caller-supplied absolute path. */
export async function geminiAttachments(cwd: string, attachments: ChatAttachment[]) {
  const media: GeminiMedia[] = [], other: ChatAttachment[] = []
  let remaining = GEMINI_MEDIA_LIMIT
  for (const attachment of attachments) {
    if (!isGeminiMedia(attachment)) {
      other.push(attachment)
      continue
    }
    const name = path.basename(attachment.relativePath)
    if (!name || /[\\/:\0]/u.test(name) || name === "." || name === ".." || attachment.relativePath !== "./.stillon/uploads/" + name)
      throw new Error("Invalid media upload. Reattach the file.")
    const directory = getProjectUploadDir(cwd)
    const file = path.join(directory, name)
    if (path.resolve(attachment.absolutePath) !== file || await realpath(file) !== path.join(getProjectUploadDir(await realpath(cwd)), name))
      throw new Error("Attached media must be uploaded to this workspace.")
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size !== attachment.size)
        throw new Error("Attached media changed or is unavailable. Reattach the file.")
      if (stat.size > remaining) throw new Error("Attached media cannot exceed 12 MiB combined.")
      remaining -= stat.size
      const bytes = Buffer.alloc(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) throw new Error("Media upload is incomplete.")
        offset += bytesRead
      }
      const detected = await fileTypeFromBuffer(bytes)
      const mimeType = detected?.mime ?? ""
      const type = images.has(mimeType) ? "image" : audio.has(mimeType) ? "audio" : resources.has(mimeType) ? "resource" : null
      if (!type || attachment.mimeType.split("/")[0] !== mimeType.split("/")[0])
        throw new Error("Unsupported Attached media. Try PNG, JPEG, WebP, MP3 or WAV.")
      media.push({ type, name, mimeType: mimeType === "audio/x-m4a" ? "audio/mp4" : mimeType, data: bytes.toString("base64") })
    } finally { await handle.close() }
  }
  return { media, other }
}
