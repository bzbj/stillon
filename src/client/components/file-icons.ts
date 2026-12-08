import {
  File, FileArchive, FileAudio, FileCode2, FileImage, FileJson, FileSpreadsheet,
  FileText, FileVideoCamera, Presentation, ReceiptText, ScrollText, type LucideIcon,
} from "lucide-react"
import { imageContentType } from "../../shared/file-renderers"
import { classifyAttachmentIcon, type AttachmentIconKind } from "./messages/attachmentPreview"

const icons: Record<AttachmentIconKind, LucideIcon> = {
  image: FileImage,
  pdf: ReceiptText,
  markdown: ScrollText,
  json: FileJson,
  table: FileSpreadsheet,
  code: FileCode2,
  text: FileText,
  archive: FileArchive,
  audio: FileAudio,
  video: FileVideoCamera,
  file: File,
}

const officeIcons = new Map<string, LucideIcon>([
  ["doc", FileText], ["docx", FileText], ["odt", FileText], ["rtf", FileText], ["pages", FileText],
  ["xls", FileSpreadsheet], ["xlsx", FileSpreadsheet], ["ods", FileSpreadsheet], ["numbers", FileSpreadsheet],
  ["ppt", Presentation], ["pptx", Presentation], ["odp", Presentation],
])

export function getFileIcon(name: string, mimeType?: string): LucideIcon {
  if (mimeType !== undefined) return icons[classifyAttachmentIcon({ displayName: name, mimeType })]

  const dot = name.lastIndexOf(".")
  if (dot === -1) return File
  const extension = name.slice(dot + 1).toLowerCase()
  return officeIcons.get(extension)
    ?? icons[classifyAttachmentIcon({ displayName: name, mimeType: imageContentType(name) ?? "" })]
}
