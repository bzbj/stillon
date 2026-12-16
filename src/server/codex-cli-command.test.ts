import { describe, expect, test } from "bun:test"
import { createDesktopDiscovery, getCodexCliCommand } from "./codex-cli-command"

describe("getCodexCliCommand", () => {
  test("keeps a platform fallback when discovery has no environment", async () => {
    expect(await getCodexCliCommand("win32", {}, async () => undefined)).toBe("codex.cmd")
    expect(await getCodexCliCommand("darwin", {}, async () => undefined)).toBe("codex")
    expect(await getCodexCliCommand("linux", {}, async () => undefined)).toBe("codex")
  })
})

test("explicit CLI wins without probing the desktop app", async () => {
  let calls = 0
  const discover = async () => { calls++; return "/desktop" }
  expect(await getCodexCliCommand("darwin", { CODEX_EXECUTABLE: "~/custom", HOME: "/home/example" }, discover)).toBe("/home/example/custom")
  expect(calls).toBe(0)
  expect(await getCodexCliCommand("darwin", { PATH: "" }, discover)).toBe("/desktop")
  expect(calls).toBe(1)
})

test("Windows shares probes and rediscovers a moved Store package immediately", async () => {
  let root = "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1"
  const queries: string[] = [], probes: string[] = []
  const discover = createDesktopDiscovery("win32", "", async (command, args) => {
    if (command.endsWith("powershell.exe")) {
      queries.push(args.join(" "))
      return root
    }
    probes.push(command)
    return "help"
  }, file => file.startsWith(root))
  const first = root + "\\app\\resources\\codex.exe"
  expect(await Promise.all([discover(), discover()])).toEqual([first, first])
  expect(await discover()).toBe(first)
  expect(queries).toHaveLength(1)
  expect(queries[0]).toContain("Get-AppxPackage -Name OpenAI.Codex")
  expect(queries[0]).toContain("PublisherId")
  root = root.replace("_1", "_2")
  const second = root + "\\app\\resources\\codex.exe"
  expect(await discover()).toBe(second)
  expect(probes).toEqual([first, second])
  expect(queries).toHaveLength(2)
})

test("macOS checks both application folders and skips incompatible bundles", async () => {
  const attempts: string[] = []
  const discover = createDesktopDiscovery("darwin", "/home/example", async (command, args) => {
    attempts.push([command, ...args].join(" "))
    if (command.startsWith("/Applications/")) throw new Error("unsupported")
    return "help"
  }, () => true)
  const suffix = "/Applications/Codex.app/Contents/Resources/codex"
  expect(await discover()).toBe("/home/example" + suffix)
  expect(attempts).toEqual([suffix + " app-server --help", "/home/example" + suffix + " app-server --help"])
})

test("missing or failed package queries and unavailable binaries preserve fallback", async () => {
  for (const result of ["", "relative", "C:\\Apps\\Codex", null]) {
    const discover = createDesktopDiscovery("win32", "", async () => {
      if (result === null) throw new Error("timeout")
      return result
    }, () => false)
    expect(await getCodexCliCommand("win32", {}, discover)).toBe("codex.cmd")
  }
})
