import { createHash } from "node:crypto"
import { z } from "zod"
import { WORKSPACE_FILE_LIMIT, WORKSPACE_FILE_COUNT } from "../shared/workspace-target"

// The signed envelope includes names, lengths and content hashes, never host
// paths. Binary data follows the JSON line, outside the control protocol.
export const packetType = "application/vnd.stillon.workspace-files"
// Safe pre-launch failures. Never propagate an executor exception or a path.
export const attachmentRejection = z.enum(["ATTACHMENT_SAVE_FAILED","ATTACHMENT_VERIFICATION_FAILED","ATTACHMENT_ACCESS_EXPIRED"])
const metadataLimit = 256 * 1024
export const transferName = z.string().min(1).max(255)
  .refine(name => !/[\\/\u0000-\u001f\u007f]/.test(name) && name!=="." && name!=="..")
export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
export const manifest = z.array(z.object({
  name:transferName, size:z.number().int().min(0).max(WORKSPACE_FILE_LIMIT),
  sha256:z.string().regex(/^[a-f0-9]{64}$/),
}).strict()).min(1).max(WORKSPACE_FILE_COUNT)
  .refine(items=>items.reduce((n,f)=>n+f.size,0)<=WORKSPACE_FILE_LIMIT)
export type Transfer = { files:z.infer<typeof manifest>; bytes:Buffer }

export function checkTransfer(files:unknown,bytes:Buffer):Transfer {
  const list=manifest.parse(files)
  let offset=0
  for (const f of list) {
    const part=bytes.subarray(offset,offset+f.size)
    if (part.length!==f.size || digest(part)!==f.sha256) throw Error("INVALID_ATTACHMENTS")
    offset+=f.size
  }
  if (offset!==bytes.length) throw Error("INVALID_ATTACHMENTS")
  return {files:list,bytes}
}

export function pack(metadata:unknown,bytes:Buffer) {
  const line=Buffer.from(JSON.stringify(metadata)+"\n")
  if (line.length>metadataLimit || bytes.length>WORKSPACE_FILE_LIMIT) throw Error("INVALID_ATTACHMENTS")
  return Buffer.concat([line,bytes])
}

export async function unpack(request:Request, expected?:string, authorize?:(metadata:unknown)=>void) {
  const max=metadataLimit+WORKSPACE_FILE_LIMIT
  if (request.headers.get("content-type")!==packetType || Number(request.headers.get("content-length"))>max ||
      !request.body) throw Error("INVALID_ATTACHMENTS")
  const reader=request.body.getReader()
  let size=0
  const parts:Uint8Array[]=[]
  let header=0
  let metadata:unknown
  try {
    for (;;) {
      const {done,value}=await reader.read()
      if (done)break
      parts.push(value)
      size+=value.byteLength
      if (!header) {
        const newline=value.indexOf(10)
        if (newline>=0) {
          header=size-value.byteLength+newline+1
          if (header>metadataLimit)throw Error("INVALID_ATTACHMENTS")
          metadata=JSON.parse(Buffer.concat(parts,header).toString("utf8"))
          // Check device proof before buffering the rest of the upload.
          authorize?.(metadata)
        } else if (size>=metadataLimit) throw Error("INVALID_ATTACHMENTS")
      }
      if (size>max || (header && size-header>WORKSPACE_FILE_LIMIT)) throw Error("INVALID_ATTACHMENTS")
    }
    if (!header)throw Error("INVALID_ATTACHMENTS")
    const body=Buffer.concat(parts,size)
    if (expected!==undefined && digest(body)!==expected) throw Error("INVALID_ATTACHMENTS")
    return {metadata,bytes:body.subarray(header)}
  } catch (error) {
    await reader.cancel().catch(()=>{})
    throw error
  }
}
