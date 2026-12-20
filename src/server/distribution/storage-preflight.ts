import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { lstat, readdir, statfs } from "node:fs/promises"
import path from "node:path"
import { exists,json } from "../updater/files"
import { withWorkerLease } from "../updater/lease"
import { setBackupPolicy, type Maintenance } from "../updater/backup-policy"
import { collect } from "../updater/retention"
import type { UpdateDeployment,UpdateState } from "../updater/model"

const MiB = 1024 ** 2
const amount = (bytes:number) => Math.ceil(bytes / MiB) + " MiB"

async function ask(message:string) {
  const run = promisify(execFile)
  if (process.platform === "darwin") {
    const script = 'button returned of (display dialog ' + JSON.stringify(message) + ' with title "StillOn" buttons {"No", "Yes"} default button "No")'
    return (await run("/usr/bin/osascript",["-e",script])).stdout.trim() === "Yes"
  }
  if (process.platform !== "win32") return false
  const exe = path.join(process.env.SystemRoot ?? "C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe")
  const cmd = "Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.MessageBox]::Show($env:STILLON_PROMPT,'StillOn','YesNo','Question','Button2')"
  return (await run(exe, ["-NoProfile","-NonInteractive","-Command",cmd],{windowsHide:true, env:{...process.env,STILLON_PROMPT:message}})).stdout.trim() === "Yes"
}

async function bytes(file:string): Promise<number> {
  const info = await lstat(file)
  if (info.isFile()) return info.size
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error("Check the data location before upgrading.")
  let total = 0
  for (const child of await readdir(file)) total += await bytes(path.join(file,child))
  return total
}

async function shortage(dir:string, required:number) {
  let available: number
  if (process.platform === "darwin") {
    // Use the native volume report on both Intel and Apple Silicon. Do not
    // parse the mount point, which can contain spaces or non-ASCII text.
    const { stdout } = await promisify(execFile)("/bin/df", ["-kP", dir], {
      timeout: 10000, env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
    })
    const fields = stdout.split("\n")[1]?.match(/^.+?\s+\d+\s+\d+\s+(-?\d+)\s+\d+%\s/)
    if (!fields) throw Error("Could not verify available disk space. Check the installation drive.")
    available = Number(fields[1]) * 1024
  } else {
    const stat = await statfs(dir)
    available = stat.bavail * stat.bsize
  }
  if (!Number.isFinite(available)) throw Error("Could not verify available disk space.")
  return Math.max(0, required - Math.max(0, available))
}

export async function preflight(deployment:UpdateDeployment, packageBytes:number, move:string|undefined, interactive:boolean) {
  const {root,dataRoot} = deployment
  const data = await exists(dataRoot) ? await bytes(dataRoot) : 0
  const reserve = 64 * MiB
  const required = packageBytes + reserve + (move ? 0 : data)
  if (move && await shortage(move, data*2 + reserve)) throw Error("Not enough space for both copies on the destination. Keep your original location.")
  if (interactive) {
    let checked = false
    await withWorkerLease(deployment, async ()=>{
      if (await shortage(root,required) && await exists(path.join(root,"state.json"))) {
        const state = await json<UpdateState>(path.join(root,"state.json"))
        const review:Maintenance = {action:"review",selected:new Set(),items:[],completed:false}
        await collect(root,state,review)
        if (review.completed && review.items.length) {
          const list = review.items.map(item=>new Date(item.date).toISOString().slice(0,10)+" ("+amount(item.bytes)+")")
          if (await ask("More space is needed. Permanently delete these older recovery points? "+list.join(", "))) {
            await collect(root,state,{...review,action:"remove",selected:new Set(review.items.map(item=>item.id))})
          }
        }
      }
      if (!await shortage(root,required) && !await exists(path.join(root,"backup-policy.json"))) {
        const enabled = await ask("This update may need "+amount(required)+". Automatically manage future upgrade backups? Keep the last two verified recovery points and delete older eligible backups. Existing backups stay unchanged.")
        await setBackupPolicy(root,enabled)
      }
      checked = true
    })
    if (!checked) throw Error("Another update is running. Try again after it finishes.")
  }
  const missing = await shortage(root, required)
  if (missing) throw Error("Free at least "+amount(missing)+" more on the update drive and try again.")
}
