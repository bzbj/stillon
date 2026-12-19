// Disposable hosted runners only. This tests the launchers, never a real login.
import { test, expect } from "bun:test"
import { copyFile, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"

test.skipIf(process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true" || process.env.STILLON_DISPOSABLE_DRIVE_TEST !== "github-hosted")(
  "Windows C/D launcher fixture, including refusal to accept a service restart", async () => {
  const home = await mkdtemp("C:\\StillOn test ")
  const root = "D:\\StillOn-" + randomUUID().replaceAll("-","")
  await mkdir(root)
  const cli = path.join(home,"codex.cmd")
  const projects = new Map<string,string>()
  const chats = new Map<string,any>()
  const server = Bun.serve({
    hostname:"127.0.0.1",port:0,
    fetch(req,server) {
      if (new URL(req.url).pathname === "/api/provider-setup/codex/status")
        return Response.json({provider:"codex",state:"ready",executable:cli})
      if (!server.upgrade(req)) return new Response(null,{status:400})
    },
    websocket:{async message(ws, data) {
      const {id,type,command,topic} = JSON.parse(String(data))
      if (type === "subscribe") {
        ws.send(JSON.stringify({id,type:"snapshot",snapshot:{type:"chat",data:chats.get(topic.chatId)}}))
        return
      }
      if (command.type === "project.open") {
        const projectId = randomUUID()
        projects.set(projectId,command.localPath)
        ws.send(JSON.stringify({id,type:"ack",result:{projectId}}))
        return
      }
      const localPath = projects.get(command.projectId)!
      const chatId = randomUUID()
      const content = await readFile(path.join(localPath,"first-in.txt"),"utf8")
      await writeFile(path.join(localPath,"first-out.txt"),content)
      chats.set(chatId,{runtime:{localPath,chatId,projectId:command.projectId,sessionToken:randomUUID(),status:"idle",provider:"codex"},
        messages:[{kind:"user_prompt",content:command.content},{kind:"assistant_text",text:"DONE"},{kind:"result",subtype:"success"}]})
      ws.send(JSON.stringify({id,type:"ack",result:{chatId}}))
    }},
  })
  try {
    const managed = path.join(root,"ManagedUpdates")
    const runtime = path.join(managed,"releases","desktop-stage-"+randomUUID().replaceAll("-",""))
    for (const folder of ["App",".stillon/data","ManagedUpdates"]) await mkdir(path.join(root,folder),{recursive:true})
    await mkdir(path.join(runtime,"runtime"),{recursive:true})
    await copyFile(process.execPath,path.join(runtime,"runtime/bun.exe"))
    await writeFile(path.join(root,"App/StillOn.exe"),"fixture")
    await writeFile(path.join(home,".stillon-location"),root)
    await writeFile(cli,"@echo off\r\nexit /b 0\r\n")
    await writeFile(path.join(managed,"control.json"),JSON.stringify({runtime}))
    await writeFile(path.join(managed,"deployment.json"),JSON.stringify({launch:{homeDirectory:home},dataRoot:path.join(root,".stillon"),port:server.port}))
    async function run(file:string, ok:boolean) {
      const env = {USERPROFILE:home,HOME:home,Path:home+";"+process.env.SystemRoot+"\\System32",SystemRoot:process.env.SystemRoot,
        PSModulePath:process.env.PSModulePath,ProgramData:process.env.ProgramData,ProgramFiles:process.env.ProgramFiles,
        LOCALAPPDATA:path.join(home,"AppData","Local"),APPDATA:path.join(home,"AppData","Roaming"),
        WINDIR:process.env.SystemRoot, TEMP:home,TMP:home,ComSpec:process.env.ComSpec,PATHEXT:".EXE;.CMD;.BAT"}
      const child = Bun.spawn([process.env.ComSpec!, "/d","/c",file],{cwd:import.meta.dir,env,stdin:"ignore",stdout:"pipe",stderr:"pipe"})
      const [exit,out,err] = await Promise.all([child.exited,new Response(child.stdout).text(),new Response(child.stderr).text()])
      expect(exit === 0, out + err).toBe(ok)
      return out + err
    }
    await run("CheckLogin.cmd",true)
    expect(await run("Before.cmd",true)).toContain("Phase one complete")
    expect([...projects.values()].map(p => p[0])).toEqual(["C","D"])
    expect(await run("After.cmd",false)).toContain("Restart Windows")
  } finally {
    await server.stop(true)
    await rm(home,{recursive:true,force:true})
    await rm(root,{recursive:true,force:true})
  }
},300000)
