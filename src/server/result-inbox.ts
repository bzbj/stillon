import { randomUUID } from "node:crypto"
import { lstat } from "node:fs/promises"
import path from "node:path"
import type { Database } from "bun:sqlite"
import type { ResultReceipt } from "../shared/task-followup"
import { scopeKey, type WorkspaceSelection } from "./workspace-selection"
import type { TaskResults } from "./task-results"
import { digest, manifest } from "./workspace-packet"
import { snapshotFile, uploadDirectory } from "./workspace-files"
import { FileToolError, saveWorkspaceFile } from "./workspace-download"
import { getUploadCandidateNames } from "./uploads"

type Row = {parent:string; request:string; destination:string; task:string|null}
type Batch = {prefix:string; files:ReturnType<typeof manifest.parse>}
type Status = {resultGrant:string|null; resultBatch:string|null; receivedFiles:string|null; resultError:string|null}
type Endpoint = (index?:number)=>Promise<Response>

export function resultAllowed(selection:WorkspaceSelection, parent:string, destination:string, request:string) {
  const choice = selection.session(parent)
  const grant = selection.grant(parent)
  // Shared browsing is issued only for a live full-collaboration selection.
  // The gateway and recipient also check its membership and consent on each read.
  return !!grant && choice?.request === request &&
    (grant.hostId ? grant.browse===true && scopeKey.safeParse(choice.scope).success : !grant.shared && choice.scope==="local") &&
    (grant.hostId ?? "")+":"+grant.workspaceId===destination
}

export type ResultAccess = {selection:WorkspaceSelection; results:TaskResults}

function failure(e:unknown) {
  if (e instanceof FileToolError) return e.stage+" · "+e.code
  return "transfer · UNAVAILABLE"
}

async function checkResponse(endpoint:Endpoint, valid:()=>boolean, index?:number) {
  if (!valid()) throw new FileToolError("authorization","ACCESS_EXPIRED")
  const response = await endpoint(index).catch((error:unknown)=>{
    if (!valid()) throw new FileToolError("authorization","ACCESS_EXPIRED")
    throw error
  })
  if (!valid() || !response.ok) {
    await response.body?.cancel().catch(()=>{})
    if (!valid() || response.status===403) throw new FileToolError("authorization","ACCESS_EXPIRED")
    if (response.status===404 || response.status===410) throw new FileToolError("source","NO_RESULT_OR_EXPIRED")
    throw new FileToolError("transfer","UNAVAILABLE")
  }
  return response
}

// A stable receiver-chosen name and an immutable manifest make an interrupted
// save recoverable even when the app stopped between link() and the DB write.
export class ResultInbox {
  constructor(private db:Database) {
    const fields = db.query<{name:string},[]>("PRAGMA table_info(workspace_reply)").all()
    for (const field of ["resultGrant","resultBatch","receivedFiles","resultError"])
      if (!fields.some(c=>c.name===field)) db.exec("ALTER TABLE workspace_reply ADD COLUMN "+field+" TEXT")
  }

  status(row:Pick<Row,"parent"|"request">) {
    return this.db.query<Status,[string,string]>(
      "SELECT resultGrant,resultBatch,receivedFiles,resultError FROM workspace_reply WHERE parent=? AND request=? AND dismissed=0"
    ).get(row.parent,row.request)
  }

  receipts(row:Pick<Row,"parent"|"request">) {
    const state = this.status(row)
    return state?.resultGrant ? {
      resultFiles: JSON.parse(state.receivedFiles ?? "[]") as ResultReceipt[],
      resultError:state.resultError ?? undefined
    } : {}
  }

  async receive(row:Row, project:{id:string;localPath:string}, endpoint:Endpoint, valid:()=>boolean) {
    const state = this.status(row)
    if (!state?.resultGrant) return
    const set = (error:string|null,files:ResultReceipt[])=>this.db.query(
      "UPDATE workspace_reply SET receivedFiles=?,resultError=? WHERE parent=? AND request=?"
    ).run(JSON.stringify(files),error,row.parent,row.request)
    const receipts:ResultReceipt[]=[]
    try {
      const response = await checkResponse(endpoint,valid)
      const files = manifest.safeParse(await response.json().catch(()=>null))
      if (!files.success) throw new FileToolError("source","INVALID_MANIFEST")
      if (!valid()) throw new FileToolError("authorization","ACCESS_EXPIRED")
      const batch:Batch = state.resultBatch ? JSON.parse(state.resultBatch) : { prefix:randomUUID(), files:files.data }
      if (JSON.stringify(batch.files)!==JSON.stringify(files.data)) throw new FileToolError("verification","MANIFEST_CHANGED")
      this.db.query("UPDATE workspace_reply SET resultBatch=? WHERE parent=? AND request=?")
        .run(JSON.stringify(batch),row.parent,row.request)
      for (const [i,item] of batch.files.entries()) {
        if (!valid()) throw new FileToolError("authorization","ACCESS_EXPIRED")
        const {dir} = await uploadDirectory(project,true).catch(()=>{throw new FileToolError("save","DESTINATION_UNAVAILABLE")})
        const name = batch.prefix+"-"+i+"-"+getUploadCandidateNames(item.name,174).first
        const file = path.join(dir,name)
        const existing = await lstat(file).catch(error=>{
          if (error.code!=="ENOENT") throw new FileToolError("save","DESTINATION_UNAVAILABLE")
          return null
        })
        if (existing) {
          const stored = await snapshotFile(file,item.size,item.size).catch(()=>null)
          if (!stored || digest(stored)!==item.sha256)
            throw new FileToolError("save","DESTINATION_EXISTS")
        } else {
          const bytes = await checkResponse(endpoint,valid,i)
          const size = bytes.headers.get("x-stillon-file-size") ?? bytes.headers.get("content-length")
          if (size!==String(item.size)) {
            await bytes.body?.cancel().catch(()=>{})
            throw new FileToolError("transfer","SIZE_MISMATCH")
          }
          // The upload directory could have changed while the device was offline.
          if ((await uploadDirectory(project,false).catch(()=>null))?.dir!==dir) {
            await bytes.body?.cancel().catch(()=>{})
            throw new FileToolError("save","DESTINATION_UNAVAILABLE")
          }
          await saveWorkspaceFile(bytes,dir,name,item.sha256,valid)
        }
        receipts.push({name:item.name,bytes:item.size,sha256:item.sha256,path:"./.stillon/uploads/"+name,
          url:"/api/projects/"+encodeURIComponent(project.id)+"/uploads/"+encodeURIComponent(name)+"/content?download=1"})
        set(null,receipts)
      }
    } catch (error) {
      set(failure(error),receipts.length ? receipts : JSON.parse(state.receivedFiles ?? "[]"))
    }
  }
}
