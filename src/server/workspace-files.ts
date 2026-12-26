import { constants } from "node:fs"
import { lstat, mkdir, open, realpath, unlink } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import type { ChatAttachment } from "../shared/types"
import { WORKSPACE_FILE_COUNT, WORKSPACE_FILE_LIMIT } from "../shared/workspace-target"
import { getProjectUploadDir } from "./paths"
import { persistProjectUpload } from "./uploads"
import { checkTransfer, digest, transferName, type Transfer } from "./workspace-packet"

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
async function uploadDirectory(project:Project,create:boolean) {
  const root=await realpath(project.localPath)
  const dir=getProjectUploadDir(root)
  for (const part of [path.dirname(dir),dir]) {
    if (create) await mkdir(part).catch(e=>{if(e.code!=="EEXIST") throw e})
    if (!(await lstat(part)).isDirectory()) throw Error("INVALID_ATTACHMENTS")
  }
  return {root,dir}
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
    const source=path.join(dir,storedName)
    const stat=await lstat(source)
    if (!stat.isFile() || stat.size!==file.size || stat.nlink!==1) throw Error("INVALID_ATTACHMENTS")
    const fd=await open(source,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0))
    try {
      const actual=await fd.stat()
      if (!actual.isFile() || actual.size!==file.size || actual.nlink!==1 || actual.dev!==stat.dev || actual.ino!==stat.ino)
        throw Error("INVALID_ATTACHMENTS")
      const bytes=Buffer.alloc(file.size)
      let offset=0
      while(offset<bytes.length){
        const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset)
        if(!bytesRead) throw Error("INVALID_ATTACHMENTS")
        offset+=bytesRead
      }
      if ((await fd.stat()).size!==file.size || digest(bytes)!==file.uploadDigest) throw Error("INVALID_ATTACHMENTS")
      chunks.push(bytes)
      files.push({name:transferName.parse(file.displayName),size:file.size,sha256:file.uploadDigest})
    } finally { await fd.close() }
  }
  return {files,bytes:Buffer.concat(chunks)}
}

// Only the receiving computer creates attachment paths. Roll back this batch
// if consent changes, a write fails or the agent rejects the message.
export async function withTransferredFiles<T>(project:Project,transfer:Transfer,
  valid:()=>boolean,send:(attachments:ChatAttachment[])=>Promise<T>) {
  const {files,bytes}=checkTransfer(transfer.files,transfer.bytes)
  if (!valid()) throw Error("ACCESS_EXPIRED")
  const {root}=await uploadDirectory(project,true)
  const attachments:ChatAttachment[]=[]
  let offset=0
  try {
    for (const file of files) {
      if (!valid()) throw Error("ACCESS_EXPIRED")
      const saved=await persistProjectUpload({localPath:root,projectId:project.id,
        fileName:file.name,bytes:bytes.subarray(offset,offset+file.size)})
      attachments.push(saved)
      offset+=file.size
    }
    if (!valid()) throw Error("ACCESS_EXPIRED")
    return await send(attachments)
  } catch (error) {
    await Promise.allSettled(attachments.map(a=>unlink(a.absolutePath)))
    throw error
  }
}
