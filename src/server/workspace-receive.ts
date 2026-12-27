import { z } from "zod"
import { attachmentRejection, manifest, unpack } from "./workspace-packet"
import { AttachmentRejection, withTransferredFiles } from "./workspace-files"
import type { RemoteOperations } from "./connect/operations"
import type { AgentCoordinator } from "./agent"
import type { EventStore } from "./event-store"

const taskBody=z.object({
  op:z.string().regex(/^\d{13}-[\w-]{16,80}$/), text:z.string().trim().min(1).max(12000),
  member:z.string().regex(/^[a-f0-9]{32}$/).optional(),epoch:z.string().uuid().optional(),
  chatId:z.string().min(1).max(256).optional(),provider:z.enum(["claude","codex"]).optional(),
  resultHandoff:z.literal(true).optional(),resultGrant:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  files:z.union([manifest,z.tuple([])])
}).strict()

// Called only for a POST bound to this workspace and body by a gateway lease.
// The same operation ID protects the write and the chat launch together.
export async function receiveWorkspaceTask(req:Request,expected:string,workspace:string,owner:string,shared:boolean,
  allowed:(member?:string,epoch?:string,requireFull?:boolean)=>boolean,store:EventStore,agent:AgentCoordinator,receipts:RemoteOperations) {
  const failed=(status:number)=>Response.json({error:"ATTACHMENT_TASK_UNAVAILABLE"},{status})
  const packet=await unpack(req,expected).catch(()=>null)
  const parsed=taskBody.safeParse(packet?.metadata)
  if(!packet || !parsed.success)return failed(400)
  const {op:id,files,member,epoch,text,chatId,provider,resultGrant,resultHandoff}=parsed.data
  if(shared ? (!member || !epoch || provider) : (member || epoch || resultHandoff))return failed(403)
  if(resultHandoff && !files.length)return failed(403)
  // A signed result request also needs the packet to bind its return scope.
  if(!files.length && ((!resultGrant && (!shared || !chatId)) || packet.bytes.length)) return failed(403)
  const project=store.getProject(workspace)
  const valid=()=>!req.signal.aborted && !!project && store.getProject(workspace)?.localPath===project.localPath &&
    (!chatId || (store.getChat(chatId)?.projectId===workspace && !store.getChat(chatId)?.archivedAt)) && allowed(member,epoch,!!chatId || !!resultGrant || !!resultHandoff)
  if(!project || !valid())return failed(403)
  const command={type:"chat.send" as const,projectId:workspace,content:text,provider,chatId,requireIdle:true}
  try {
    const receipt={...command,files,member,epoch,resultGrant,resultHandoff}
    const prior=receipts.begin(owner,id,receipt)
    if(prior) {
      if (prior.type==="ack") return Response.json(prior.result)
      const code=attachmentRejection.safeParse(prior.type==="error" ? prior.message : undefined)
      return code.success ? Response.json({error:code.data},{status:409}) : failed(409)
    }
  } catch {return failed(409)}
  try {
    const access={schedules:false,sharedAgentTask:shared,...(resultGrant ? {
      delegation:{chain:[workspace],root:id,pending:{count:0},resultGrant}
    } : {})}
    const sent=files.length ? await withTransferredFiles(project,{files,bytes:packet.bytes},valid,attachments=>
      agent.send({...command,attachments},access)) : await agent.send(command,access)
    if(!("runId" in sent) || !sent.runId)throw Error("TASK_SUBMIT_UNCONFIRMED")
    // Replay this exact receipt on identical retries, including older
    // receipts that predate the read-back check and carry no marker.
    const result={chatId:sent.chatId,runId:sent.runId,...(files.length ? {verifiedFiles:1} : {})}
    receipts.finish(owner,{v:1,type:"ack",id,result})
    return Response.json(result)
  } catch (error) {
    if (error instanceof AttachmentRejection) {
      receipts.finish(owner,{v:1,type:"error",id,message:error.code})
      return Response.json({error:error.code},{status:409})
    }
    receipts.finish(owner,{v:1,type:"error",id,message:"ATTACHMENT_TASK_UNAVAILABLE"})
    return failed(409)
  }
}
