import { afterEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ServiceCommandResult, ServiceCommandRunner } from "../service/types"
import { installUpdateWorker, macosUpdaterPlist, windowsUpdaterXml } from "./native"
import type { UpdateDeployment } from "./model"

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function deployment(): Promise<UpdateDeployment> {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-worker-registration-")); roots.push(root)
  return { schema: 1, platform: "darwin", architecture: "arm64", root, controller: path.join(root, "controller.js"),
    port: 3210, dataRoot: path.join(root, ".stillon"), launch: {
      executable: process.execPath, args: [], workingDirectory: root, homeDirectory: root, pathEnvironment: process.env.PATH ?? "",
    } }
}
const result = (code = 0, stderr = ""): ServiceCommandResult => ({ code, stderr, stdout: "", signal: null })

test.skipIf(process.platform === "win32")("worker replacement waits for asynchronous launchd removal before bootstrap", async () => {
  const calls: string[] = []
  const responses = [result(), result(), result(), result(), result(113), result()]
  const run: ServiceCommandRunner = async (_command, args) => {
    calls.push(args[0]!)
    const response = responses.shift()
    if (!response) throw new Error("Unexpected launchctl call")
    if (args[0] === "bootstrap") expect(responses).toHaveLength(0)
    return response
  }
  await installUpdateWorker(await deployment(), run)
  expect(calls).toEqual(["print", "bootout", "print", "print", "print", "bootstrap"])
})

test.skipIf(process.platform === "win32")("worker replacement refuses to bootstrap after an unload inspection failure", async () => {
  const calls: string[] = []
  const responses = [result(), result(), result(1, "Operation not permitted")]
  const run: ServiceCommandRunner = async (_command, args) => {
    calls.push(args[0]!); return responses.shift()!
  }
  await expect(installUpdateWorker(await deployment(), run)).rejects.toThrow("Operation not permitted")
  expect(calls).toEqual(["print", "bootout", "print"])
})

test.skipIf(process.platform === "win32")("worker bootstrap failure retains launchctl diagnostics", async () => {
  const run: ServiceCommandRunner = async (_command, args) => args[0] === "print"
    ? result(113) : result(5, "Bootstrap failed: 5: Input/output error")
  await expect(installUpdateWorker(await deployment(), run)).rejects.toThrow("Register updater failed (exit code 5): Bootstrap failed: 5: Input/output error")
})


test.skipIf(process.platform === "win32")("failed launchd inspection preserves an existing worker definition", async () => {
  const config = await deployment()
  const directory = path.join(config.launch.homeDirectory, "Library", "LaunchAgents")
  const file = path.join(directory, "com.bzbj.stillon.updater.plist")
  await mkdir(directory, { recursive: true }); await writeFile(file, "existing worker definition")
  const run: ServiceCommandRunner = async () => result(1, "Operation not permitted")
  await expect(installUpdateWorker(config, run)).rejects.toThrow("Inspect updater failed")
  expect(await readFile(file, "utf8")).toBe("existing worker definition")
})

test("updater keeps the stable owner before Bun and dotenv arguments", async () => {
  const config = await deployment()
  config.launch.environmentFile = "/Users/example/env"
  const original = macosUpdaterPlist(config)
  expect(original).toContain("<key>ProcessType</key><string>Background</string>")
  config.launch.responsibleExecutable = "/Users/example/Agent & Tools/StillOn Agent"
  const plist = macosUpdaterPlist(config)
  const prefix = "<string>/Users/example/Agent &amp; Tools/StillOn Agent</string>"
  expect(plist.replace(prefix, "").replace("<key>ExitTimeOut</key><integer>30</integer>\n", "")).toBe(original)
  expect(plist).toContain(prefix + `<string>${config.launch.executable}</string><string>--env-file</string>`)
})

test("only the user-requested desktop worker runs as Standard on macOS",async()=>{
  const spec=await deployment()
  const desktop={ agent: "com.bzbj.stillon.desktop-transition", task: "StillOn Desktop Transition", mode: "desktop-worker", file: "desktop-transition-task.xml" }
  expect(macosUpdaterPlist(spec,desktop)).toContain("<key>ProcessType</key><string>Standard</string>")
  expect(macosUpdaterPlist(spec)).toContain("<key>ProcessType</key><string>Background</string>")
})

test("a desktop installer never shares a Windows log handle with the old update worker", async () => {
  const spec = await deployment()
  const desktop = { agent: "com.bzbj.stillon.desktop-transition", task: "StillOn Desktop Transition", mode: "desktop-worker", file: "desktop-transition-task.xml" }
  const command = (xml: string) => Buffer.from(xml.match(/-EncodedCommand ([^<]+)/)![1]!, "base64").toString("utf16le")
  expect(command(windowsUpdaterXml(spec, "test"))).toContain("\\worker.log' 2>&1")
  expect(command(windowsUpdaterXml(spec, "test", new Date(), desktop))).toContain("\\desktop-worker.log' 2>&1")
})
