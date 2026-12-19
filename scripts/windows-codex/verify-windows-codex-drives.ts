// Standalone opt-in acceptance for a real Windows desktop, run with the installed Bun.
import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import path from "node:path"
import { execFileSync } from "node:child_process"
import type { ChatSnapshot } from "../../src/shared/types"
import type { ClientCommand } from "../../src/shared/protocol"

class CheckFailed extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new CheckFailed(message)
}
export const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
type RecordForDrive = { chat: string; workspace: string; sessionHash: string; memoryHash: string }
type State = { boot: number; run: string; executableHash: string; drives: RecordForDrive[] }
export function verifyRestart(state: State, boot: number, executable: string) {
  check(Number.isSafeInteger(state.boot) && boot > state.boot, "Restart Windows and sign back in before phase two.")
  check(state.executableHash === digest(executable), "The detected Codex executable changed.")
  check(/^[a-f0-9-]{36}$/.test(state.run) && state.drives.length === 2 &&
    state.drives[0].chat !== state.drives[1].chat, "Incomplete checkpoint.")
}

export function checkSession(s: ChatSnapshot, folder: string, saved?: RecordForDrive) {
  const r = s.runtime
  check(r.provider === "codex" && same(r.localPath, folder), "Wrong provider or workspace.")
  check(r.status === "idle" && !r.isDraining && r.sessionToken, "Chat is not idle or lacks a Codex session.")
  const sessionHash = digest(r.sessionToken)
  if (saved) check(r.chatId === saved.chat && r.projectId === saved.workspace && sessionHash === saved.sessionHash,
    "StillOn chat or Codex session changed.")
  return sessionHash
}

export function checkOutput(text: string, nonce: string, memoryHash: string, resume: boolean) {
  const parts = text.trim().split(/\s+/)
  check(parts[0] === nonce && parts.length === (resume ? 2 : 1), "Workspace read/write proof failed.")
  if (resume) check(digest(parts[1]) === memoryHash, "Codex did not recall the first turn.")
}

async function request(origin: string, body: {type:"command";command:ClientCommand} | {type:"subscribe";topic:{type:"chat";chatId:string}}) {
  const Client = WebSocket as unknown as new (url:string, options:Bun.WebSocketOptions) => WebSocket
  const socket = new Client(origin.replace("http:", "ws:") + "/ws", { headers: { Origin: origin } })
  const id = randomUUID()
  try {
    return await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new CheckFailed("StillOn did not respond.")), 30000)
      socket.onopen = () => socket.send(JSON.stringify({v:1,id,...body}))
      socket.onmessage = event => {
        const msg = JSON.parse(String(event.data))
        if (msg.id !== id) return
        clearTimeout(timer)
        if (msg.type === "ack") resolve(msg.result)
        else if (msg.type === "snapshot" && msg.snapshot?.data) resolve(msg.snapshot.data)
        else reject(new CheckFailed("StillOn rejected the request or the chat is unavailable."))
      }
      socket.onclose = socket.onerror = () => { clearTimeout(timer); reject(new CheckFailed("Cannot reach local StillOn.")) }
    })
  } finally { socket.close() }
}

export async function exercise(origin: string, folder: string, saved?: RecordForDrive) {
  const snapshot = (chatId: string): Promise<ChatSnapshot> => request(origin, {type:"subscribe",topic:{type:"chat",chatId}})
  if (saved) checkSession(await snapshot(saved.chat), folder, saved)
  const nonce = randomUUID()
  const memory = randomUUID()
  const memoryHash = saved?.memoryHash ?? digest(memory)
  const prefix = saved ? "second-" + randomUUID() : "first"
  const output = path.join(folder, prefix + "-out.txt")
  await writeFile(path.join(folder, prefix + "-in.txt"), nonce, {flag:"wx"})
  const task = saved
    ? "Read " + prefix + "-in.txt. Write its content, one space and the memory code from our first turn into " + prefix + "-out.txt."
    : "Remember this memory code for our next turn only: " + memory +
      ". Do not save the code in any file. Read first-in.txt and copy only its content into first-out.txt."
  const content = task + " Use local file tools only in this workspace. Write plain UTF-8. Reply only DONE."
  const target = saved ? {chatId:saved.chat} : {projectId:(await request(origin, {
    type:"command",command:{type:"project.open",localPath:folder}
  })).projectId}
  const sent = await request(origin, {type:"command",command:{type:"chat.send",...target,
    requireIdle:true,provider:"codex",permissionMode:"request",content}})
  check(sent?.chatId && !sent.queued && (!saved || saved.chat === sent.chatId), "Turn was queued or redirected.")
  const deadline = Date.now() + 240000
  while (Date.now() < deadline) {
    await Bun.sleep(1200)
    const s = await snapshot(sent.chatId)
    check(!["failed","stop_failed","waiting_for_user"].includes(s.runtime.status),
      "Turn failed or needs manual approval. Inspect the test chat. No approval was granted.")
    if (s.runtime.status !== "idle" || s.runtime.isDraining) continue
    const start = s.messages.map(m => m.kind === "user_prompt" ? m.content : "").lastIndexOf(content)
    if (start < 0) continue
    const turn = s.messages.slice(start + 1)
    check(turn.some(m => m.kind === "result" && !m.isError && m.subtype === "success") &&
      turn.some(m => m.kind === "assistant_text" && m.text.includes("DONE")), "No successful reply in the requested turn.")
    const sessionHash = checkSession(s, folder, saved)
    check((await lstat(output)).isFile() && (await lstat(output)).size < 1024, "Unexpected output file.")
    checkOutput(await readFile(output,"utf8"),nonce,memoryHash,!!saved)
    return {chat:sent.chatId as string,workspace:s.runtime.projectId,sessionHash,memoryHash}
  }
  throw new CheckFailed("Timed out. Check the test chat before retrying.")
}

let step = "installation"
async function main(phase: string) {
  check(process.platform === "win32" && (phase === "before" || phase === "after"), "Run before or after on Windows.")
  const home = process.env.USERPROFILE!
  check(/^C:\\/i.test(await realpath(home)), "Use a test account with its profile on C.")
  const root = await readFile(path.join(home,".stillon-location"),"utf8")
  check(/^D:\\StillOn-[a-f0-9]{32}$/.test(root) && same(root,await realpath(root)), "Expected StillOn on D.")
  const deployment = JSON.parse(await readFile(path.join(root,"ManagedUpdates/deployment.json"),"utf8"))
  const data = path.join(root,".stillon/data")
  check(same(deployment.launch.homeDirectory,home) && same(deployment.dataRoot,path.dirname(data))
    && same(await realpath(data),data) && same(await realpath(path.join(root,"App/StillOn.exe")),path.join(root,"App/StillOn.exe"))
    && Number.isInteger(deployment.port), "Wrong installation, profile or port.")
  const overrides = await readFile(path.join(data,"provider-cli.json"),"utf8").catch(e => {
    if (e.code === "ENOENT") return "{}"
    throw e
  })
  check(!JSON.parse(overrides).codex && !process.env.CODEX_EXECUTABLE, "Automatic discovery requires no executable override.")
  step = "Codex discovery and login"
  const origin = "http://127.0.0.1:" + deployment.port
  const status = await fetch(origin + "/api/provider-setup/codex/status",{redirect:"error",signal:AbortSignal.timeout(30000)})
  const cli = await status.json() as {state:string;executable?:string;provider:string}
  check(status.ok && cli.provider === "codex" && cli.state === "ready" && cli.executable, "Codex was not discovered and signed in.")
  const executable = (await realpath(cli.executable)).toLowerCase()
  check(executable.startsWith("c:\\"), "Detected Codex outside C.")
  const baseline = await readFile(path.join(home,".stillon-codex-test-baseline"),"utf8")
  check(executable === (await realpath(baseline)).toLowerCase(), "StillOn detected a different Codex than the login check.")
  step = "Windows boot time"
  const boot = Number(execFileSync(path.join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    ["-NoProfile","-NonInteractive","-Command","(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('yyyyMMddHHmmss')"],
    {encoding:"utf8",timeout:90000,stdio:["ignore","pipe","ignore"]}).trim())
  check(Number.isSafeInteger(boot) && boot > 0,"Cannot verify Windows boot time.")
  step = "reboot checkpoint"
  const checkpoint = path.join(root,"codex-acceptance.json")
  const resume = phase === "after"
  const state: State = resume ? JSON.parse(await readFile(checkpoint,"utf8")) :
    {boot,run:randomUUID(),executableHash:digest(executable),drives:[]}
  if (resume) verifyRestart(state,boot,executable)
  else check(!await Bun.file(checkpoint).exists(), "A checkpoint already exists. Run After.cmd after restarting Windows.")
  console.log("PASS StillOn D, Codex C, existing login ready" + (resume ? ", new Windows boot" : ""))
  for (const [i,base] of [home,root].entries()) {
    step = base.slice(0,2) + " workspace"
    const folder = path.join(base, "StillOn test " + state.run)
    if (!resume) await mkdir(folder)
    check(same(await realpath(folder),folder),"Unexpected workspace redirect.")
    const result = await exercise(origin,folder,resume ? state.drives[i] : undefined)
    if (!resume) state.drives.push(result)
    console.log("PASS " + base.slice(0,2) + " read and write" + (resume ? ", matching chat, session and recall" : ""))
  }
  step = "save checkpoint"
  if (!resume) await writeFile(checkpoint,JSON.stringify(state),{flag:"wx"})
  console.log(resume ? "PASS cross-drive Codex acceptance" : "Phase one complete. Restart Windows, sign in and run After.cmd.")
}

if (import.meta.main) await main(process.argv[2]).catch(error => {
  const code = (error as NodeJS.ErrnoException)?.code
  console.error("FAIL",step,error instanceof CheckFailed ? error.message :
    typeof code === "string" && /^[A-Z_]+$/.test(code) ? code : "Check this step and retry.")
  process.exitCode = 1
})
