import { expect, test } from "bun:test"
import { mkdtemp, readdir, readFile, rm, writeFile, symlink, link } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WORKSPACE_FILE_LIMIT } from "../shared/workspace-target"
import { getProjectUploadDir } from "./paths"
import { persistProjectUpload } from "./uploads"
import { digest, checkTransfer, manifest, pack, packetType, unpack } from "./workspace-packet"
import { readUploads, withTransferredFiles } from "./workspace-files"
import { RemoteOperations } from "./connect/operations"
import { receiveWorkspaceTask } from "./workspace-receive"

const bytes=Buffer.from("quarterly report")
const item={name:"报告.csv",size:bytes.length,sha256:digest(bytes)}
const transfer={bytes,files:[item]}
const request=(body:Buffer)=>new Request("http://127.0.0.1/",{method:"POST",body:new Uint8Array(body),headers:{"content-type":packetType}})
test("transfer manifest checks content, count, combined bytes, names and framing",async()=>{
  expect(checkTransfer([item],bytes).files).toEqual([item])
  for (const name of ["..","./x","../test","/tmp/a","c:\\file","test\n.csv"])
    expect(manifest.safeParse([{...item,name}]).success).toBeFalse()
  expect(manifest.safeParse(Array(51).fill(item)).success).toBeFalse()
  expect(manifest.safeParse([{...item,size:WORKSPACE_FILE_LIMIT},item]).success).toBeFalse()
  expect(()=>checkTransfer([item],Buffer.alloc(bytes.length))).toThrow()
  expect(()=>checkTransfer([item],Buffer.concat([bytes,bytes]))).toThrow()
  const body=pack({files:[item]},bytes)
  expect((await unpack(request(body),digest(body))).bytes).toEqual(bytes)
  await expect(unpack(request(body),"0".repeat(64))).rejects.toThrow()
  await expect(unpack(request(Buffer.alloc(10)))).rejects.toThrow()
})

test("only matching, unchanged uploads can cross workspaces and failed launches roll back copies",async()=>{
  const project={id:"self",localPath:await mkdtemp(join(tmpdir(),"task-upload-"))}
  try {
    const upload=await persistProjectUpload({...project,fileName:item.name,projectId:project.id,bytes})
    expect((await readUploads(project,[upload])).bytes).toEqual(bytes)
    await expect(withTransferredFiles(project,transfer,()=>true,async()=>{throw Error("busy")})).rejects.toThrow()
    expect(await readdir(getProjectUploadDir(project.localPath))).toEqual([item.name])
    await writeFile(upload.absolutePath,Buffer.alloc(bytes.length))
    await expect(readUploads(project,[upload])).rejects.toThrow()
    await rm(upload.absolutePath)
    const other=join(project.localPath,"secret")
    await writeFile(other,bytes)
    await link(other,upload.absolutePath)
    await expect(readUploads(project,[upload])).rejects.toThrow()
    if(process.platform!=="win32"){
      await rm(upload.absolutePath)
      await symlink(other,upload.absolutePath)
      await expect(readUploads(project,[upload])).rejects.toThrow()
    }
  } finally {await rm(project.localPath,{recursive:true,force:true})}
})

test("file task receipts survive retries without duplicating files or granting a shared continuation",async()=>{
  const project={id:"target",localPath:await mkdtemp(join(tmpdir(),"task-retry-"))}
  const receipts=new RemoteOperations(project.localPath)
  try{
    const store={
      getProject:()=>project,
      getChat:(id:string)=>id==="missing" ? undefined : {
        projectId:id==="foreign"?"other":project.id,archivedAt:id==="archived"?Date.now():undefined
      }
    }
    let calls=0
    const agent={async send(command:any,access:{sharedAgentTask?:boolean}) {
      expect(access.sharedAgentTask).toBe(true)
      expect(command.attachments[0].displayName).toBe(item.name)
      expect(await readFile(command.attachments[0].absolutePath)).toEqual(bytes)
      calls++
      return {chatId:"chat",runId:"run"}
    }}
    const task={op:Date.now()+"-"+crypto.randomUUID(),member:"a".repeat(32),epoch:crypto.randomUUID(),text:"Review",files:[item]}
    const submit=(override:object={},allow=true,full=false)=>{
      const body=pack({...task,...override},bytes)
      return receiveWorkspaceTask(request(body),digest(body),project.id,"binding",true,
        (member,epoch,resume)=>allow && (!resume || full) && member===task.member && epoch===task.epoch,store as any,agent as any,receipts)
    }
    expect((await submit({chatId:"old"})).status).toBe(403)
    for(const chatId of ["missing","foreign","archived"]){
      expect((await submit({chatId},true,true)).status).toBe(403)
    }
    expect((await submit({epoch:crypto.randomUUID()})).status).toBe(403)
    expect((await submit()).status).toBe(200)
    expect((await submit()).status).toBe(200)
    expect((await submit({text:"Changed"})).status).toBe(409)
    expect((await submit({},false)).status).toBe(403)
    expect(calls).toBe(1)
    expect(await readdir(getProjectUploadDir(project.localPath))).toEqual([item.name])
  }finally{receipts.close();await rm(project.localPath,{recursive:true,force:true})}
})
