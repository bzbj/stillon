import { expect, test } from "bun:test"
import { checkTransitionAccess, disableCompletedSetup, waitForLogs } from "./windows-transition"
import { runServiceCommand } from "../service"
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import type { ServiceLaunchSpec } from "../service/types"

const reply = (stdout: string, code = 0) => ({ stdout, stderr: "", code, signal: null })
const high = "<RunLevel>HighestAvailable</RunLevel>"
const low = "<RunLevel>LeastPrivilege</RunLevel>"
test("reject elevated snapshots before switching even with writable ACLs", async () => {
  let calls = 0
  const run = async () => { calls++; return reply("allowed") }
  await expect(checkTransitionAccess(run, high)).rejects.toThrow("highest privileges")
  await expect(checkTransitionAccess(run, low, high)).rejects.toThrow("StillOn Updater")
  expect(calls).toBe(0)
  await checkTransitionAccess(run, low, low)
  expect(calls).toBe(2)
  await expect(checkTransitionAccess(async () => reply("denied"), low)).rejects.toThrow("before switching")
})

test("disable only the matching setup action and propagate permission failures", async () => {
  const xml = "<Command>conhost.exe</Command><Arguments>--headless powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ABCD</Arguments>"
  const calls: string[][] = []
  const run = async (_: string, args: string[]) => { calls.push(args); return reply(xml, args[0] === "/Change" ? 1 : 0) }
  await disableCompletedSetup(run, "ABC")
  expect(calls.length).toBe(1)
  await expect(disableCompletedSetup(run, "ABCD")).rejects.toThrow("disable")
  expect(calls[2]).toEqual(["/Change", "/TN", "StillOn Setup", "/Disable"])
})

test("require explicit evidence of released logs", async () => {
  const launch = { homeDirectory: "C:\\Example" } as ServiceLaunchSpec
  await expect(waitForLogs(async () => reply(""), launch)).rejects.toThrow("service.out.log")
  await expect(waitForLogs(async () => reply("released", 1), launch)).rejects.toThrow("service.err.log")
  await waitForLogs(async () => reply("released"), launch)
})

test.skipIf(process.platform !== "win32")("Windows log probe rejects a live writer and preserves log contents", async () => {
  const homeDirectory = await mkdtemp(path.join(os.tmpdir(), "probe-"))
  const launch = { homeDirectory, localAppDataDirectory: homeDirectory } as ServiceLaunchSpec
  const file = path.join(homeDirectory, "StillOn", "service.out.log")
  try {
    await mkdir(path.dirname(file))
    await writeFile(file, "original")
    const child = Bun.spawn(["powershell.exe", "-NoProfile", "-Command",
      "$s = [IO.File]::Open($env:TEST_LOG, 'Open', 'Write', 'Read'); Write-Output ready; Start-Sleep 30"],
      { env: { ...process.env, TEST_LOG: file }, stdout: "pipe" })
    try {
      expect(new TextDecoder().decode((await child.stdout.getReader().read()).value)).toContain("ready")
      await expect(waitForLogs(runServiceCommand, launch)).rejects.toThrow("service.out.log")
    } finally { child.kill(); await child.exited }
    await waitForLogs(runServiceCommand, launch)
    expect(await readFile(file, "utf8")).toBe("original")
  } finally { await rm(homeDirectory, { recursive: true, force: true }) }
}, 45000)

test("task suspension precedes owned tree shutdown, including interrupted registration replacement", async () => {
  const { suspendRegisteredTask } = await import("./windows-transition")
  const old = "A".repeat(60), next = "B".repeat(60)
  const action = (owner: string) => "<Command>conhost.exe</Command><Arguments>--headless powershell.exe -NoLogo -WindowStyle Hidden -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + owner + "</Arguments>"
  const seen: string[] = []
  let xml = low + action(old)
  let denied = false
  const run = async (_: string, args: string[]) => {
    seen.push(args[0])
    return reply(xml, denied && args[0] === "/Change" ? 1 : 0)
  }
  const stop = async (identity: string) => { seen.push(identity) }
  await suspendRegisteredTask(run, "StillOn", [old, next], stop)
  expect(seen).toEqual(["/Query", "/Change", old, next])
  for (const unexpected of [action(next), high + action(old), action(old) + action(old), action(old).replace("conhost.exe", "unrecognized.exe")]) {
    seen.length = 0
    xml = unexpected
    await expect(suspendRegisteredTask(run, "StillOn", [old], stop)).rejects.toThrow()
    expect(seen).toEqual(["/Query"])
  }
  seen.length = 0
  denied = true
  xml = action(old)
  await expect(suspendRegisteredTask(run, "StillOn", [old], stop)).rejects.toThrow("Suspend")
  expect(seen).toEqual(["/Query", "/Change"])
  seen.length = 0
  xml = "<Settings><Enabled>false</Enabled></Settings>" + action(next)
  await suspendRegisteredTask(run, "StillOn", [old, next], stop)
  expect(seen).toEqual(["/Query", old, next])
})
