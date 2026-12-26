import { expect, test } from "bun:test"
import path from "node:path"
import { scopedRunner } from "../../../scripts/rehearse-managed-updates-windows"
import { waitForLogs } from "../distribution/windows-transition"
import { getWindowsServicePaths } from "../service/windows"
import { checkTaskAccess } from "./windows-task-access"

const root = path.resolve("fixture with spaces")
const launch = {
  executable: "bun", args: [], workingDirectory: root, homeDirectory: path.join(root, "home"),
  localAppDataDirectory: path.join(root, "local"), pathEnvironment: "",
}
const base = "StillOn.Rehearsal." + crypto.randomUUID()
const scope = { app: base + ".App", updater: base + ".Updater" }

test("Windows recovery rehearsal probes the isolated task and only its two log files", async () => {
  const seen: string[] = []
  const run = scopedRunner(scope, { root, launch }, async (command, args, options) => {
    expect(command).toBe("powershell.exe")
    const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le")
    if (options?.env) {
      const paths = getWindowsServicePaths(launch)
      expect(options.env.STILLON_OUT_PROBE).toBe(paths.stdoutLog)
      expect(options.env.STILLON_ERR_PROBE).toBe(paths.stderrLog)
      expect(script).toContain("STILLON_OUT_PROBE")
      seen.push("logs")
      return { code: 0, signal: null, stdout: "released", stderr: "" }
    }
    expect(script).toContain("GetTask('" + scope.app + "')")
    expect(script).not.toContain("GetTask('StillOn')")
    seen.push("task")
    return { code: 0, signal: null, stdout: "allowed", stderr: "" }
  })
  await checkTaskAccess(run)
  await waitForLogs(run, launch)
  expect(seen).toEqual(["task", "logs"])
})

test("Windows rehearsal rejects changed PowerShell commands and foreign log paths before execution", async () => {
  let calls = 0
  const run = scopedRunner(scope, { root, launch }, async () => {
    calls++
    return { code: 0, signal: null, stdout: "released", stderr: "" }
  })
  await expect(waitForLogs(run, { ...launch, localAppDataDirectory: path.join(root, "other") })).rejects.toThrow()
  await expect(waitForLogs((command, args, options) => run(command, [...args, "extra"], options), launch)).rejects.toThrow()
  await expect(run("schtasks.exe", ["/Query", "/TN", "unrelated"])).rejects.toThrow()
  expect(calls).toBe(0)
})

test("Windows rehearsal surfaces a real log lock instead of reporting a task permission error", async () => {
  const run = scopedRunner(scope, { root, launch }, async () => ({
    code: 1, signal: null, stdout: "", stderr: "",
  }))
  await expect(waitForLogs(run, launch)).rejects.toThrow("Cannot open service.out.log")
})
