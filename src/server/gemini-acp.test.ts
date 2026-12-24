import { test, expect } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { ProviderAddons } from "./provider-addons"
import type { HarnessEvent } from "./harness-types"

test("Gemini ACP bundled lifecycle, session replay, permissions and stop", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "gemini acp "))
  try {
    const windows = process.platform === "win32"
    const file = path.join(root, windows ? "gemini.cmd" : "gemini")
    const fixture = path.resolve(import.meta.dir, "../../test-fixtures/gemini-acp.mjs")
    await writeFile(file, windows ? `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n` :
      `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 })
    let scenario = ""
    const setup = async () => {
      const manager = new ProviderAddons(root, () => ({ HOME: root, USERPROFILE: root, TEMP: root, TMP: root, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT, WINDIR: process.env.WINDIR, GEMINI_TEST_SCENARIO: scenario, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GEMINI_EXECUTABLE: file }))
      await manager.initialize(root)
      return manager
    }
    const build = Bun.spawn([process.execPath, "-e",
      'import { buildGeminiAddon } from "./scripts/build-provider-addon"; await Bun.write(process.argv[1], JSON.stringify(await buildGeminiAddon()))',
      path.join(root, "gemini.stillon-addon")], { cwd: path.resolve(import.meta.dir, "../.."), stderr: "inherit" })
    expect(await build.exited).toBe(0)
    if (windows) {
      const {cliCommand} = await import("../../addons/cli-command")
      const cmd = cliCommand(file,["--version"],process.env)
      const probe = Bun.spawn([cmd.command,...cmd.args], {cwd:root,env:{HOME:root,USERPROFILE:root,TEMP:root,TMP:root,ComSpec:process.env.ComSpec,PATHEXT:process.env.PATHEXT,WINDIR:process.env.WINDIR,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot}})
      console.log("probe",await probe.exited, (await new Response(probe.stdout).text()).slice(0,120),(await new Response(probe.stderr).text()).slice(0,430))
    }
    const manager = await setup()
    expect(manager.providers()).toEqual([])
    await manager.change("gemini", "enable")
    const status = await manager.status("gemini", false); console.log(status.state,status.message); expect(status.state).toBe("ready")
    await manager.refreshGeminiModels(true)
    const restarted = await setup()
    expect(restarted.getCatalog("gemini").models.map(m => m.id)).toEqual(["default", "pro", "flash"])
    for (const [model, sessionToken] of [["pro", null], ["flash", "gemini-test-session"]] as const) {
      const turn = await restarted.startTurn("gemini", { cwd: root, model, sessionToken, content: "describe", permissionMode: "request",
        media: [{ type: "image", mimeType: "image/png", data: "YWJj" }, { type: "audio", mimeType: "audio/wav", data: "Zg==" }],
        onToolRequest: async () => ({ discarded: true }) })
      const events = []
      for await (const event of turn.stream) events.push(event)
      expect(events.at(-1)?.entry).toMatchObject({ result: `${sessionToken ? "resumed" : "new"} ${model} text image/png=3 audio/wav=1`, isError: false })
    }
    const mixed = async () => {
      const pending = await restarted.startTurn("gemini", { cwd: root, model: "flash", sessionToken: null, content: "review", permissionMode: "request",
        media: [{ type: "image", mimeType: "image/png", data: "YWJj" },
          ...(scenario === "text" ? [] : [{ type: "resource" as const, mimeType: "application/pdf", data: "JVBERg==" }])],
        onToolRequest: async () => ({ discarded: true }) })
      const events: HarnessEvent[] = []
      for await (const event of pending.stream) events.push(event)
      return events
    }
    scenario = "config"
    expect((await mixed()).at(-1)?.entry).toMatchObject({ result: "new flash text image/png=3 application/pdf=4", isError: false })
    scenario = "missing"
    await expect(restarted.refreshGeminiModels(true)).rejects.toThrow()
    expect(restarted.getCatalog("gemini").models.map(m => m.id)).toEqual(["default", "pro", "flash"])
    for (scenario of ["missing", "text"]) {
      const events = await mixed()
      expect(events).toHaveLength(1)
      expect(events[0]?.entry).toMatchObject({ kind: "result", isError: true })
    }
    scenario = ""
    let preview = ""
    const turn = (content: string, sessionToken: string | null = null, decision = "Deny") =>
      restarted.startTurn("gemini", { cwd: root, sessionToken, content, model: "default", permissionMode: "request",
        onToolRequest: async ({ tool }) => {
          preview = JSON.stringify(tool.input)
          return { answers: { decision: [decision] } }
        } })
    async function collect(...args: Parameters<typeof turn>) {
      const events: HarnessEvent[] = []
      for await (const event of (await turn(...args)).stream) events.push(event)
      return events
    }
    const first = await collect("hello")
    expect(first[0]?.sessionToken).toBe("gemini-test-session")
    expect(first.at(-1)?.entry).toMatchObject({ result: "new response", isError: false })
    const resumed = await collect("again", first[0]?.sessionToken)
    expect(resumed.at(-1)?.entry).toMatchObject({ result: "resumed response" })
    expect(JSON.stringify(resumed)).not.toContain("old history")
    expect((await collect("again", "lost")).at(-1)?.entry).toMatchObject({ isError: true })
    expect((await collect("permission")).at(-1)?.entry).toMatchObject({ result: "deny" })
    expect((await collect("permission", null, "Allow once")).at(-1)?.entry).toMatchObject({ result: "once" })
    const permissionEvents = await collect("long-permission", null, "Allow once")
    expect(permissionEvents.at(-1)?.entry).toMatchObject({ result: "once" })
    const card = permissionEvents.find(event => event.entry?.kind === "tool_call")?.entry
    expect(card?.kind === "tool_call" && JSON.stringify(card.tool.input)).toBe(preview)
    expect(preview).toContain("x".repeat(9000) + "END_COMMAND")
    expect(preview).toContain("before edit")
    expect(preview).toContain("after edit")
    expect((await collect("large-permission", null, "Allow once")).at(-1)?.entry).toMatchObject({ result: "deny" })
    expect(preview).toContain("128 KiB")
    expect(preview).not.toContain("Allow once")
    const toolEvents = await collect("tools")
    expect(toolEvents.map(e => e.entry?.kind)).toEqual([undefined, "tool_call", "tool_result", "assistant_text", "result"])
    let revoked = false
    const revoking = await restarted.startTurn("gemini", { cwd: root, sessionToken: null, content: "revoke", model: "default",
      permissionMode: "request", onToolRequest: ({ signal }) => new Promise(resolve => {
        signal?.addEventListener("abort", () => { revoked = true; resolve({ discarded: true }) })
      }) })
    for await (const event of revoking.stream) {
      if (event.entry?.kind === "result") expect(event.entry.result).toBe("cancelled")
    }
    expect(revoked).toBe(true)
    const holding = await turn("hold")
    for await (const event of holding.stream) { if (event.sessionToken) await holding.interrupt() }
    await restarted.change("gemini", "disable")
    expect(restarted.providers()).toEqual([])
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(e => console.error(e.code)) }
}, 30000)
