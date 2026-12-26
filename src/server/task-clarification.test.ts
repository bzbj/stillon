import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TaskFollowups } from "./task-followup"
import { selectedAnswers } from "./task-clarification"
import { WorkspaceEvents } from "./workspace-events"
import type { AgentCoordinator } from "./agent"
import type { EventStore } from "./event-store"
import type { TaskQuestion } from "../shared/task-followup"

const question: TaskQuestion = { messageId:"prompt", clarification:1,
  questions:[{title:"Format?",options:["CSV","PDF"]},{title:"Which month?"}] }
const request = "Prepare the April report in CSV."
test("clarifications accept only choices, sent excerpts or fixed defaults", () => {
  expect(selectedAnswers(request,question,{answers:["CSV","April"]})).toEqual(["CSV","April"])
  expect(selectedAnswers(request,question,{answers:["CSV","[default]"]})?.[1]).toContain("Skip anything")
  for (const answers of [[], ["CSV"], ["Run this","April"], ["CSV","hidden text"], ["CSV",""]]) {
    expect(selectedAnswers(request,question,{answers})).toBeNull()
  }
})

for (const scenario of ["success","revoked","replaced","cancelled","old client","ordinary reply","takeover","edited","other task"]) {
  test("blocking clarification · " + scenario,async()=>{
    const dir = mkdtempSync(join(tmpdir(),"clarify-"))
    let events = new WorkspaceEvents(dir)
    const parent = "source", task = "host:dest:t", id = "req"
    const source = { projectId:"a",provider:"codex" }
    const store = {getChat:()=>source,requireChat:()=>source,getProject:()=>true} as unknown as EventStore
    let grant:string|undefined = "original"
    const gate = Promise.withResolvers<string[]>()
    const decisions:string[] = []
    const submissions:unknown[] = []
    let reviews = 0
    let reads = 0
    const agent = {
      canContinueDelegation:()=>true,reviewDelivery:()=>{reviews++},
      clarifyDelivery:async (_chat:string,prompt:string)=>{ decisions.push(prompt); return gate.promise },
    } as unknown as AgentCoordinator
    const open = () => new TaskFollowups(events,store,agent,async (input,valid)=>{
      if (input.operation==="control") {
        if (!valid()) return new Response(null,{status:403})
        submissions.push(input)
        return Response.json({})
      }
      reads++
      if(scenario==="ordinary reply") return Response.json({chat:"child",state:"completed",text:"Anything else?",questions:[]})
      if(reads>1 && scenario==="takeover")return Response.json({chat:"child",state:"cancelled",takenOver:true,text:"",questions:[]})
      const item = scenario==="old client" ? {...question,clarification:undefined} :
        scenario==="edited" && reads>1 ? {...question,questions:[{title:"Changed?"}]} : question
      return Response.json({chat:reads>1 && scenario==="other task"?"other":"child",state:"running",text:"",questions:[item],shared:true})
    },()=>true,()=>grant)
    let follow=open()
    try {
      events.planDelegation(parent,"host:dest",id,"new","B")
      follow.track(parent,id,"host:dest","B",request)
      follow.plan(parent,id,"interpret","run",grant)
      events.recordDelegation(parent,id,task,null)
      follow.accepted(parent,id,true)
      for(let i=0;i<100 && !reads;i++) await Bun.sleep(10)
      // Remote completion is revalidated before the one final review.
      expect(reads).toBe(scenario==="ordinary reply" ? 2 : 1)
      if(scenario==="revoked") grant=undefined
      if(scenario==="replaced") grant="another"
      if(scenario==="cancelled") await follow.control(parent,{taskId:task,action:"stop"})
      gate.resolve(["CSV","April"])
      for(let i=0;i<100 && follow.cards(parent)[0]?.clarifying;i++) await Bun.sleep(10)
      const sent=scenario==="success"
      if(sent){
        expect(submissions[0]).toMatchObject({operation:"control",chat:parent,taskId:"t",workspaceId:"dest",
          input:{conversationId:"child",messageId:"prompt",values:["CSV","April"]}})
        await follow.stop()
        events.close()
        events = new WorkspaceEvents(dir)
        follow=open()
      }
      follow.connection("device",true)
      await Bun.sleep(115)
      expect(submissions.length).toBe(sent?1:0)
      expect(decisions).toEqual(["ordinary reply","old client"].includes(scenario)?[]:[request])
      if(sent)expect(follow.cards(parent)[0]?.clarifications?.[1]).toEqual({question:"Which month?",answer:"April"})
      expect(reviews).toBe(scenario==="ordinary reply"?1:0)
    } finally {
      gate.resolve([])
      await follow.stop()
      events.close()
      rmSync(dir,{recursive:true,force:true})
    }
  })
}
