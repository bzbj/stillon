import { constants } from "node:fs"
import { lstat, mkdir, open, realpath, unlink } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import type { ChatAttachment } from "../shared/types"
import { isHiddenTreePath } from "../shared/project-tree"
import { WORKSPACE_FILE_COUNT, WORKSPACE_FILE_LIMIT } from "../shared/workspace-target"
import { getProjectUploadDir } from "./paths"
import { createIgnoreFilter, treeDirectoryPath } from "./project-tree"
import { persistProjectUpload } from "./uploads"
import { type attachmentRejection, checkTransfer, digest, transferName, type Transfer } from "./workspace-packet"

type Project = {id:string;localPath:string}
export const uploadRefs=z.array(z.object({
  id:z.string().uuid(),displayName:transferName,storedName:transferName,
  kind:z.enum(["file","image"]),mimeType:z.string().max(160).regex(/^[\w.+\-/; =]*$/),
  size:z.number().int().nonnegative(),uploadDigest:z.string().regex(/^[a-f0-9]{64}$/).optional()
}).strict()).min(1).max(WORKSPACE_FILE_COUNT)

export function resolveUploads(project:Project,refs:z.infer<typeof uploadRefs>):ChatAttachment[] {
  return refs.map(({storedName,...file})=>({
    ...file,relativePath:"./.stillon/uploads/"+storedName,
    absolutePath:path.join(getProjectUploadDir(project.localPath),storedName),
    contentUrl:"/api/projects/"+project.id+"/uploads/"+encodeURIComponent(storedName)+"/content"
  }))
}

// Resolve only the current message's uploads. Reject symlinks in either
// directory, linked files, non-regular files and edits after the user uploaded.
export async function uploadDirectory(project:Project,create:boolean) {
  const root=await realpath(project.localPath)
  const dir=getProjectUploadDir(root)
  for (const part of [path.dirname(dir),dir]) {
    if (create) await mkdir(part).catch(e=>{if(e.code!=="EEXIST") throw e})
    if (!(await lstat(part)).isDirectory()) throw Error("INVALID_ATTACHMENTS")
  }
  return {root,dir}
}

// Read through one descriptor, reject links and bound allocations even if the
// source grows. Only this in-memory copy is used after owner confirmation.
export async function snapshotFile(source:string,remaining:number,expectedSize?:number) {
  const stat=await lstat(source)
  if (!stat.isFile() || stat.nlink!==1 || (expectedSize!==undefined && stat.size!==expectedSize))
    throw Error("INVALID_ATTACHMENTS")
  if (stat.size>remaining) throw Error("ATTACHMENTS_TOO_LARGE")
  const fd=await open(source,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0))
  try {
    const unchanged=(actual:typeof stat)=>actual.isFile() && actual.nlink===1 && actual.dev===stat.dev &&
      actual.ino===stat.ino && actual.size===stat.size && actual.mtimeMs===stat.mtimeMs && actual.ctimeMs===stat.ctimeMs
    if (!unchanged(await fd.stat()) || await realpath(source)!==source) throw Error("INVALID_ATTACHMENTS")
    const bytes=Buffer.alloc(stat.size)
    let offset=0
    while(offset<bytes.length){
      const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset)
      if(!bytesRead) throw Error("INVALID_ATTACHMENTS")
      offset+=bytesRead
    }
    if (!unchanged(await fd.stat()) || !unchanged(await lstat(source)) || await realpath(source)!==source)
      throw Error("INVALID_ATTACHMENTS")
    return bytes
  } finally { await fd.close() }
}

// A result is a local candidate, never an instruction to forward a path.
// Apply the project tree's visibility rules to every segment and check for
// directory links before entering a child (including nested repositories).
export async function readResultFiles(project:Project,paths:string[]):Promise<Transfer> {
  try {
    if (!paths.length || paths.length>WORKSPACE_FILE_COUNT) throw Error("INVALID_ATTACHMENTS")
    const root=await realpath(project.localPath)
    const ignored=createIgnoreFilter(root)
    const seen=new Set<string>()
    const files:Transfer["files"]=[]
    const chunks:Buffer[]=[]
    let remaining=WORKSPACE_FILE_LIMIT
    for (const input of paths) {
      const relative=treeDirectoryPath(input)
      if (!relative || input.length>4096 || /[\\/]+$/.test(input) || /[:\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/.test(input) ||
          isHiddenTreePath(relative) || seen.has(relative)) throw Error("INVALID_ATTACHMENTS")
      seen.add(relative)
      const segments=relative.split("/")
      const name=transferName.parse(segments.pop())
      let parent=""
      for (const segment of segments) {
        const entry=path.join(root,parent,segment)
        if (!(await lstat(entry)).isDirectory() || await realpath(entry)!==entry ||
            (await ignored(parent,[segment+"/"])).has(segment+"/")) throw Error("INVALID_ATTACHMENTS")
        parent=parent ? parent+"/"+segment : segment
      }
      if ((await ignored(parent,[name])).has(name)) throw Error("INVALID_ATTACHMENTS")
      const bytes=await snapshotFile(path.join(root,relative),remaining)
      files.push({name,size:bytes.length,sha256:digest(bytes)})
      chunks.push(bytes)
      remaining-=bytes.length
    }
    return {files,bytes:Buffer.concat(chunks)}
  } catch (error) {
    if (error instanceof Error && error.message==="ATTACHMENTS_TOO_LARGE") throw error
    throw Error("RESULT_FILE_UNAVAILABLE")
  }
}

export async function readUploads(project:Project,attachments:ChatAttachment[]):Promise<Transfer> {
  if (!attachments.length || attachments.length>WORKSPACE_FILE_COUNT ||
      attachments.reduce((n,f)=>n+f.size,0)>WORKSPACE_FILE_LIMIT) throw Error("INVALID_ATTACHMENTS")
  const {dir}=await uploadDirectory(project,false)
  const chunks:Buffer[]=[]
  const files=[]
  for (const file of attachments) {
    const storedName=transferName.parse(path.basename(file.absolutePath))
    if(file.absolutePath!==path.join(getProjectUploadDir(project.localPath),storedName) || !file.uploadDigest)
      throw Error("INVALID_ATTACHMENTS")
    const bytes=await snapshotFile(path.join(dir,storedName),WORKSPACE_FILE_LIMIT,file.size)
    if (digest(bytes)!==file.uploadDigest) throw Error("INVALID_ATTACHMENTS")
    chunks.push(bytes)
    files.push({name:transferName.parse(file.displayName),size:file.size,sha256:file.uploadDigest})
  }
  return {files,bytes:Buffer.concat(chunks)}
}

export class AttachmentRejection extends Error {
  constructor(readonly code:z.infer<typeof attachmentRejection>) { super(code) }
}

// Only the receiving computer creates attachment paths. Roll back this batch
// if consent changes, a write fails or the agent rejects the message.
export async function withTransferredFiles<T>(project:Project,transfer:Transfer,
  valid:()=>boolean,send:(attachments:ChatAttachment[])=>Promise<T>) {
  let checked:Transfer
  try { checked=checkTransfer(transfer.files,transfer.bytes) }
  catch { throw new AttachmentRejection("ATTACHMENT_VERIFICATION_FAILED") }
  const {files,bytes}=checked
  const authorize=()=>{ if (!valid()) throw new AttachmentRejection("ATTACHMENT_ACCESS_EXPIRED") }
  authorize()
  const {root}=await uploadDirectory(project,true).catch(()=>{throw new AttachmentRejection("ATTACHMENT_SAVE_FAILED")})
  const attachments:ChatAttachment[]=[]
  let offset=0
  try {
    for (const file of files) {
      authorize()
      const saved=await persistProjectUpload({localPath:root,projectId:project.id,
        fileName:file.name,bytes:bytes.subarray(offset,offset+file.size)})
        .catch(()=>{throw new AttachmentRejection("ATTACHMENT_SAVE_FAILED")})
      attachments.push(saved)
      offset+=file.size
    }
    // The upload digest describes the input bytes. Confirm the actual saved
    // files against the signed manifest before launching the task.
    for (const [index,saved] of attachments.entries()) {
      authorize()
      const expected=files[index]!
      const stored=await snapshotFile(saved.absolutePath,expected.size,expected.size).catch(()=>null)
      if (!stored || digest(stored)!==expected.sha256) throw new AttachmentRejection("ATTACHMENT_VERIFICATION_FAILED")
    }
    authorize()
    return await send(attachments)
  } catch (error) {
    await Promise.allSettled(attachments.map(a=>unlink(a.absolutePath)))
    throw error
  }
}
