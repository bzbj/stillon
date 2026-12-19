import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { checkOutput, digest, exercise, verifyRestart } from "./windows-codex/verify-windows-codex-drives"

test("rejects a service-only restart, changed CLI, wrong file or lost recall", () => {
  const drives = ["c","d"].map(chat => ({chat,workspace:chat,sessionHash:"hash",memoryHash:"hash"}))
  const state = {boot:123, run:crypto.randomUUID(),executableHash:digest("cli"), drives}
  expect(() => verifyRestart(state,123,"cli")).toThrow("Restart Windows")
  expect(() => verifyRestart(state,124,"different")).toThrow("executable")
  verifyRestart(state,124,"cli")
  expect(() => checkOutput("wrong","file",digest("memory"),false)).toThrow("read/write")
  expect(() => checkOutput("file wrong","file",digest("memory"),true)).toThrow("recall")
})

test("loopback fixture exercises two turns with fresh files and rejects a switched thread", async () => {
  const folder = await mkdtemp(path.join(tmpdir(),"drive fixture "))
  let sessionToken = "first-session"
  let memory = ""
  let turn = ""
  const server = Bun.serve({
    port:0,hostname:"127.0.0.1",
    fetch(req,server) {
      if (req.headers.get("origin") !== new URL(req.url).origin) return new Response(null,{status:403})
      if (!server.upgrade(req)) return new Response(null,{status:400})
    },
    websocket:{async message(ws, data) {
      const {id,type,command,topic} = JSON.parse(String(data))
      if (type === "subscribe" && topic.chatId === "chat") {
        ws.send(JSON.stringify({id,type:"snapshot",snapshot:{type:"chat",data:{
          runtime:{provider:"codex",chatId:"chat",projectId:"project",localPath:folder,status:"idle",sessionToken},
          messages:[{kind:"user_prompt",content:turn},{kind:"assistant_text",text:"DONE"},{kind:"result",subtype:"success"}]
        }}}))
        return
      }
      if (command.type === "project.open" && command.localPath === folder) {
        ws.send(JSON.stringify({id,type:"ack",result:{projectId:"project"}}))
        return
      }
      if (command.type !== "chat.send" || command.permissionMode !== "request" ||
          (memory ? command.chatId !== "chat" : command.projectId !== "project")) {
        ws.send(JSON.stringify({id,type:"error"}))
        return
      }
      turn = command.content
      const prefix = turn.match(/Read ([a-f0-9-]+|first|second-[a-f0-9-]+)-in\.txt/)![1]
      const nonce = await readFile(path.join(folder,prefix+"-in.txt"),"utf8")
      await writeFile(path.join(folder,prefix+"-out.txt"),nonce + (memory ? " " + memory : ""))
      if (!memory) memory = turn.match(/only: ([a-f0-9-]+)/)![1]
      ws.send(JSON.stringify({id,type:"ack",result:{chatId:"chat"}}))
    }},
  })
  try {
    const origin = server.url.origin
    const saved = await exercise(origin,folder)
    expect((await exercise(origin,folder,saved)).sessionHash).toBe(saved.sessionHash)
    sessionToken = "other-session"
    await expect(exercise(origin,folder,saved)).rejects.toThrow("session changed")
  } finally {
    await server.stop(true)
    await rm(folder,{recursive:true,force:true})
  }
},12000)
