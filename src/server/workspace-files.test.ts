import { expect, test } from "bun:test"
import { existsSync, writeFileSync } from "node:fs"
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile, symlink, link } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WORKSPACE_FILE_LIMIT } from "../shared/workspace-target"
import { getProjectUploadDir } from "./paths"
import { persistProjectUpload } from "./uploads"
import { digest, checkTransfer, manifest, pack, packetType, unpack } from "./workspace-packet"
import { readResultFiles, readUploads, withTransferredFiles } from "./workspace-files"
import { RemoteOperations } from "./connect/operations"
import { receiveWorkspaceTask } from "./workspace-receive"

const bytes=Buffer.from("quarterly report")
const item={name:"报告.csv",size:bytes.length,sha256:digest(bytes)}
const transfer={bytes,files:[item]}
const request=(body:Buffer)=>new Request("http://127.0.0.1/",{method:"POST",body:new Uint8Array(body),headers:{"content-type":packetType}})
test("workspace results freeze visible files and enforce the same batch limits in both directions",async()=>{
  const root=await mkdtemp(join(tmpdir(),"task-result-"))
  const project={id:"self",localPath:join(root,"source")}
  try {
    const folder=join(project.localPath,"输出","二级")
    await mkdir(folder,{recursive:true})
    const one=Buffer.alloc(4_700_000,1), two=Buffer.alloc(4_700_000,2), zip=Buffer.alloc(6_897_176,3)
    const paths=["./输出/二级/合成.一.bin","输出\\二级\\合成.二.bin"]
    await writeFile(join(folder,"合成.一.bin"),one)
    await writeFile(join(folder,"合成.二.bin"),two)
    await writeFile(join(project.localPath,"交接.版本.zip"),zip)
    const batch=await readResultFiles(project,paths)
    expect(batch.files).toEqual([
      {name:"合成.一.bin",size:one.length,sha256:digest(one)},
      {name:"合成.二.bin",size:two.length,sha256:digest(two)},
    ])
    expect((await readResultFiles(project,["交接.版本.zip"])).files[0]!.sha256).toBe(digest(zip))
    await expect(readResultFiles(project,[...paths,"交接.版本.zip"])).rejects.toThrow("ATTACHMENTS_TOO_LARGE")
    await writeFile(join(folder,"合成.一.bin"),"edited")
    expect(digest(batch.bytes.subarray(0,one.length))).toBe(digest(one))
    expect(digest(batch.bytes.subarray(one.length))).toBe(digest(two))
  } finally {await rm(root,{recursive:true,force:true})}
})

test("workspace result selection rejects hidden, ignored, linked and ambiguous paths",async()=>{
  const root=await mkdtemp(join(tmpdir(),"task-result-"))
  const project={id:"self",localPath:join(root,"source")}
  try {
    const source=project.localPath
    await mkdir(join(source,"drafts"),{recursive:true})
    await mkdir(join(source,".private"))
    await mkdir(join(source,"public"))
    await writeFile(join(source,".gitignore"),"drafts/\n")
    await writeFile(join(source,"public",".gitignore"),"skip.txt\n")
    for(const path of ["public/ok.txt","public/skip.txt","drafts/file",".private/file",".hidden","../outside"])
      await writeFile(join(source,path),bytes)
    await link(join(root,"outside"),join(source,"linked"))
    const bad=[".hidden",".private/file","drafts/file","public/skip.txt","linked","../outside","..\\outside",
      "public/ok.txt/","public","missing","C:\\file","\\\\unc\\share\\file","public/ok.txt:stream",join(source,"public/ok.txt")]
    if(process.platform!=="win32"){
      await symlink(join(source,"public"),join(source,"alias"))
      await symlink(join(source,"public","ok.txt"),join(source,"indirect"))
      bad.push("alias/ok.txt","indirect")
    }
    for(const input of [[],["public/ok.txt","public\\ok.txt"],...bad.map(file=>[file])])
      await expect(readResultFiles(project,input)).rejects.toThrow("RESULT_FILE_UNAVAILABLE")
  } finally {await rm(root,{recursive:true,force:true})}
})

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

test("a modified destination fails read-back and rolls back the whole batch before launch",async()=>{
  const project={id:"target",localPath:await mkdtemp(join(tmpdir(),"task-readback-"))}
  const dir=getProjectUploadDir(project.localPath)
  const second=join(dir,"another.csv")
  let changed=false, launched=false
  try {
    const batch={files:[item,{...item,name:"another.csv"}],bytes:Buffer.concat([bytes,bytes])}
    await expect(withTransferredFiles(project,batch,()=>{
      if (!changed && existsSync(second)) {
        writeFileSync(second,Buffer.alloc(bytes.length))
        changed=true
      }
      return true
    },async()=>{launched=true})).rejects.toThrow("ATTACHMENT_VERIFICATION_FAILED")
    expect(changed).toBe(true)
    expect(launched).toBe(false)
    expect(await readdir(dir)).toEqual([])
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
    expect((await submit({resultGrant:"b".repeat(64)})).status).toBe(403)
    expect((await submit({resultHandoff:true})).status).toBe(403)
    const ack={chatId:"chat",runId:"run",verifiedFiles:1}
    expect(await (await submit()).json()).toEqual(ack)
    expect(await (await submit()).json()).toEqual(ack)
    const oldId=Date.now()+"-"+crypto.randomUUID()
    const oldAck={chatId:"old",runId:"earlier"}
    receipts.begin("binding",oldId,{type:"chat.send",projectId:project.id,content:task.text,requireIdle:true,
      files:[item],member:task.member,epoch:task.epoch} as any)
    receipts.finish("binding",{v:1,type:"ack",id:oldId,result:oldAck})
    expect(await (await submit({op:oldId})).json()).toEqual(oldAck)
    expect((await submit({text:"Changed"})).status).toBe(409)
    expect((await submit({resultHandoff:true},true,true)).status).toBe(409)
    expect((await submit({},false)).status).toBe(403)
    expect(calls).toBe(1)
    expect(await readdir(getProjectUploadDir(project.localPath))).toEqual([item.name])
  }finally{receipts.close();await rm(project.localPath,{recursive:true,force:true})}
})

test("receiver exposes only safe pre-launch stages and keeps the original failed receipt",async()=>{
  const project={id:"dest",localPath:await mkdtemp(join(tmpdir(),"save-fail-"))}
  const receipts=new RemoteOperations(project.localPath)
  let calls=0
  const op=()=>Date.now()+"-"+crypto.randomUUID()
  const submit=async (id:string,payload=bytes)=>{
    const packet=pack({op:id,text:"Synthetic",files:[item]},payload)
    const res=await receiveWorkspaceTask(request(packet),digest(packet),project.id,"owner",false,()=>true,
      {getProject:()=>project} as any,{send:()=>{calls++;throw Error("private details")}} as any,receipts)
    expect(res.status).toBe(409)
    return res.json()
  }
  try {
    const blocked=op()
    await writeFile(join(project.localPath,".stillon"),"block uploads")
    expect(await submit(blocked)).toEqual({error:"ATTACHMENT_SAVE_FAILED"})
    await rm(join(project.localPath,".stillon"))
    expect(await submit(blocked)).toEqual({error:"ATTACHMENT_SAVE_FAILED"})
    expect(await submit(op(),Buffer.alloc(item.size))).toEqual({error:"ATTACHMENT_VERIFICATION_FAILED"})
    expect(calls).toBe(0)
    expect(await submit(op())).toEqual({error:"ATTACHMENT_TASK_UNAVAILABLE"})
    expect(calls).toBe(1)
    expect(await readdir(getProjectUploadDir(project.localPath))).toEqual([])
  }finally{receipts.close();await rm(project.localPath,{recursive:true,force:true})}
})
