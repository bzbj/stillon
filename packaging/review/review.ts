// Local-only rehearsal. Native parent owns the lifetime and the private stdin pipe.
import { mkdir, open, opendir, unlink, readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { randomUUID } from "node:crypto"

export const folders = ["Desktop", "Documents", "Downloads"] as const
export async function checkFolder(home: string, name: string) {
  if (!folders.some(item => item === name)) throw new Error("Unknown folder")
  // Test opening a directory without reading files or requesting write access.
  const dir = await opendir(join(home, name))
  try { await dir.read() } finally { await dir.close() }
}
import { installKind, requireFreePort } from "../../src/server/distribution/desktop-state"
import { atomicJson, copyTree, exists, json } from "../../src/server/updater/files"
import { updateRoot } from "../../src/server/updater/model"

const build = 3
export async function reviewAction(data:string, receipt:string) {
  const populated = await exists(data) && (await readdir(data)).length > 0
  if (!await exists(receipt)) return populated ? "upgrade" : "install"
  let previous: {build:number}
  try { previous = await json(receipt) } catch { return populated ? "repair" : "missing" }
  if (!populated) return "missing"
  if (!Number.isSafeInteger(previous?.build)) return "repair"
  if (previous.build > build) throw new Error("已安装更高版本，请使用较新的测试包。")
  return previous.build === build ? "open" : "upgrade"
}

export async function productionSummary(root:string) {
  const kind = await installKind(root)
  const labels = {fresh:"未发现托管记录",desktop:"已安装桌面版","managed-source":"托管源码版",
    "registered-source":"已注册的源码服务",incomplete:"安装记录不完整",staged:"安装未完成"}
  return "正式环境 · " + labels[kind] + "（仅检测）"
}

const report = (s: string) => console.log("REVIEW " + s)
async function run() {
  for (const key of Object.keys(process.env)) if (key.startsWith("STILLON_")) delete process.env[key]
  report("PROFILE " + await productionSummary(updateRoot()).catch(() => "正式环境 · 无法读取记录（仅检测）"))
  await requireFreePort(32789)
  report("检查当前用户的数据目录")
  const dataDir = join(homedir(), ".stillon-install-review")
  const state = join(homedir(), ".stillon-install-review-state")
  const receipt = join(state, "installed.json")
  const action = await reviewAction(dataDir, receipt)
  if (action === "missing") throw new Error("已有测试版记录，但找不到对应数据目录。请检查账户或恢复目录，未创建空工作区。")
  report("ACTION " + action)
  if (action === "upgrade" || action === "repair") {
    report("正在备份并校验旧测试版数据…")
    const backup = join(state,"backups",randomUUID())
    const files = await copyTree(dataDir,join(backup,"data"))
    await atomicJson(join(backup,"manifest.json"),files)
  }
  await mkdir(dataDir, {recursive:true, mode:0o700})
  const probe = join(dataDir, randomUUID())
  const file = await open(probe, "wx", 0o600)
  await file.close()
  await unlink(probe)
  report("载入本地运行环境")
  const { startStillOnServer } = await import("../../src/server/server")
  const disabled = async () => ({enabled:false, channel:"source" as const, message:"Installation review · manual updates only"})
  report("启动本地服务 · 127.0.0.1:32789")
  const server = await startStillOnServer({
    host:"127.0.0.1", port:32789, strictPort:true, dataDir, allowedOrigins:[],
    managedUpdate:{read:disabled, request:disabled, setAutoDownload:disabled},
  })
  try {
    report("验证服务响应")
    const health = await fetch("http://127.0.0.1:32789/health", {signal:AbortSignal.timeout(10000),redirect:"error"})
    const data = await health.json() as {ok:boolean; port:number}
    if (!health.ok || !data.ok || data.port !== server.port) throw new Error("健康检查失败")
    await atomicJson(receipt,{build})
    report("READY")
    const commands = createInterface({input:process.stdin})
    for await (const name of commands) {
      if (name === "quit") break
      if (!folders.some(item => item === name)) continue
      try {
        await checkFolder(homedir(), name)
        report(name + " 可读取目录")
      } catch {
        report(name + " 无法访问，请检查目录或系统隐私设置")
      }
    }
  } finally { await server.stop() }
}
if (import.meta.main) run().then(() => process.exit(0), error => {
  const message = String(error?.message ?? "")
  report("ERROR " + (/EADDRINUSE|port.*(use|available)|32789/i.test(message) ? "端口 32789 无法使用，请检查是否已打开测试版。" :
    /EACCES|EPERM/.test(message) ? "当前用户没有访问权限，请检查目录权限。" : message.slice(0,250).replace(/[\r\n]/g, " ")))
  process.exit(1)
})
