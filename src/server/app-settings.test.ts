import { claudeModelPolicySchema } from "../shared/claude-model-policy"
import { defaultQuickCommands } from "../shared/quick-commands"
import legacyWorkspacePresets from "./test-fixtures/legacy-workspace-presets.json"
import { defaultAppearance } from "../shared/appearance"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import path from "node:path"
import { AppSettingsManager, readAppSettingsSnapshot } from "./app-settings"
import { applyClaudeModelPolicy, BUNDLED_CLAUDE_MODEL_POLICY, getProviderCatalog, getCodexModelForRole, type AppSettingsSnapshot } from "../shared/types"
import { normalizeCodexPreference as normalizeClientCodexPreference } from "../client/stores/chatPreferencesStore"

let tempDirs: string[] = []
const originalClaudePolicy = claudeModelPolicySchema.parse({ models: getProviderCatalog("claude").models, defaultModel: getProviderCatalog("claude").defaultModel })
// Match server startup explicitly; standalone runs must not depend on another test loading the policy.
beforeEach(() => applyClaudeModelPolicy(BUNDLED_CLAUDE_MODEL_POLICY))

afterEach(async () => {
  applyClaudeModelPolicy(originalClaudePolicy)
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
  tempDirs = []
})

async function createTempFilePath() {
  const dir = await mkdtemp(path.join(tmpdir(), "stillon-settings-"))
  tempDirs.push(dir)
  return path.join(dir, "settings.json")
}

test("Composer predictions require an explicit opt-in and survive restart", async () => {
  const filePath = await createTempFilePath()
  const manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    expect(manager.getSnapshot().codexPromptPredictions).toBe(false)
    await expect(manager.writePatch({ codexPromptPredictions: "true" } as never)).rejects.toThrow("boolean")
    await manager.writePatch({ codexPromptPredictions: true })
    await manager.writePatch({ codexFollowUp: "queue" })
    expect((await readAppSettingsSnapshot(filePath)).codexPromptPredictions).toBe(true)
    await manager.writePatch({ codexPromptPredictions: false })
    expect((await readAppSettingsSnapshot(filePath)).codexPromptPredictions).toBe(false)
  } finally { manager.dispose() }
})

test("Gemini default model survives unrelated patches and restart without changing approval policy", async () => {
  const filePath = await createTempFilePath()
  const manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    await manager.writePatch({ defaultProvider: "gemini", providerDefaults: { gemini: { model: "sample-pro" } } })
    await manager.writePatch({ machineName: "Test" })
    const settings = await readAppSettingsSnapshot(filePath)
    expect(settings.defaultProvider).toBe("gemini")
    expect(settings.providerDefaults.gemini).toMatchObject({ model: "sample-pro", permissionMode: "request" })
  } finally { manager.dispose() }
})

test("DeepSeek settings survive partial patches and reload without changing other providers", async () => {
  const filePath = await createTempFilePath()
  const manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    const before = manager.getSnapshot().providerDefaults.codex
    await manager.writePatch({ defaultProvider: "deepseek", providerDefaults: { deepseek: {
      model: "deepseek-v4-pro", modelOptions: { reasoningEffort: "max" }, permissionMode: "request",
    } } })
    await manager.writePatch({ providerDefaults: { deepseek: { modelOptions: { reasoningEffort: "off" } } } })
    const reloaded = await readAppSettingsSnapshot(filePath)
    expect(reloaded.defaultProvider).toBe("deepseek")
    expect(reloaded.providerDefaults.deepseek).toEqual({ model: "deepseek-v4-pro", modelOptions: { reasoningEffort: "off" }, permissionMode: "request" })
    expect(reloaded.providerDefaults.codex).toEqual(before)
  } finally { manager.dispose() }
})

test("retires saved editor choices and executable templates without resetting other preferences", async () => {
  const filePath=await createTempFilePath()
  await writeFile(filePath, JSON.stringify({theme:"dark",terminal:{scrollbackLines:2500,minColumnWidth:500},
    editor:{preset:"cursor",commandTemplate:"cursor --goto {path}"}}))
  const manager=new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    expect(manager.getSnapshot().editor).toEqual({preset:"system",commandTemplate:""})
    expect(manager.getSnapshot().theme).toBe("dark")
    expect(manager.getSnapshot().terminal).toEqual({scrollbackLines:2500,minColumnWidth:500})
    const saved=JSON.parse(await readFile(filePath,"utf8"))
    expect(saved.editor).toEqual({preset:"system",commandTemplate:""})
    const afterPatch=await manager.writePatch({editor:{preset:"custom",commandTemplate:"run-anything {path}"}} as never)
    expect(afterPatch.editor).toEqual({preset:"system",commandTemplate:""})
  } finally { manager.dispose() }
})

function expectedDisplayPath(filePath: string) {
  const homePath = homedir()
  return filePath.startsWith(`${homePath}${path.sep}`) ? `~${filePath.slice(homePath.length)}` : filePath
}

function expectedSettingsSnapshot(filePath: string, overrides: Partial<AppSettingsSnapshot> = {}): AppSettingsSnapshot {
  return {
    showSessionStatistics: false,
    codexTransport: "app-server",
    codexApiTransport: "auto",
    quickCommands: defaultQuickCommands(),
    workspaceCollapsed: {},
    workspaceCollapseVersions: {},
    browserSettingsMigrated: false,
    appearance: defaultAppearance(),
    machineName: "This Machine",
    theme: "system",
    codexPromptPredictions: false,
    codexFollowUp: "steer",
    chatSendShortcut: "enter",
    chatSoundPreference: "always",
    chatSoundId: "funk",
    terminal: {
      scrollbackLines: 1_000,
      minColumnWidth: 450,
    },
    editor: {
      preset: "system",
      commandTemplate: "",
    },
    defaultProvider: "last_used",
    defaultProjectId: null,
    providerDefaults: {
      deepseek: { model: "deepseek-flash", modelOptions: { reasoningEffort: "high" }, permissionMode: "request" },
      claude: {
        model: "claude-opus-4-8",
        modelOptions: {
          reasoningEffort: "high",
          contextWindow: "200k",
        },
        permissionMode: "acceptEdits",
      },
      codex: {
        model: getCodexModelForRole("conversation"),
        modelOptions: {
          reasoningEffort: "xhigh",
          fastMode: true,
        },
        permissionMode: "full",
      },
    },
    warning: null,
    filePathDisplay: expectedDisplayPath(filePath),
    ...overrides,
    network: overrides.network ?? {
      mode: "system",
      httpProxy: "",
      httpsProxy: "",
      allProxy: "",
      noProxy: "localhost,127.0.0.1,::1",
    },
  }
}

describe("damaged settings", () => {
  for (const [name, bytes] of [
    ["truncated JSON", Buffer.from('{"machineName":"Private name",')],
    ["empty file", Buffer.alloc(0)],
    ["whitespace", Buffer.from("  \r\n")],
    ["null", Buffer.from("null")],
    ["array", Buffer.from("[]")],
    ["primitive", Buffer.from('"text"')],
    ["invalid UTF-8", Buffer.concat([Buffer.from('{"machineName":"'), Buffer.of(0xff), Buffer.from('"}')])],
  ] as const) {
    test(`keeps the original ${name} through restart, migration and attempted saves`, async () => {
      const filePath = await createTempFilePath()
      await writeFile(filePath, bytes)
      for (let start = 0; start < 2; start++) {
        const manager = new AppSettingsManager(filePath, { defaultMachineName: "Fallback" })
        try {
          await manager.initialize()
          expect(await readFile(filePath)).toEqual(bytes)
          const snapshot = manager.getSnapshot()
          expect(snapshot.machineName).toBe("Fallback")
          expect(snapshot.warning).toContain("repair or rename")
          expect(snapshot.warning).not.toContain("Private name")
          expect((await readAppSettingsSnapshot(filePath)).warning).toBe(snapshot.warning)
          const results = await Promise.allSettled([
            manager.writePatch({ browserSettingsMigrated: true }),
            manager.writePatch({ theme: "dark" }),
          ])
          for (const result of results) {
            expect(result.status).toBe("rejected")
            if (result.status === "rejected") expect(result.reason.message).toBe(snapshot.warning)
          }
          await manager.reload({ persistNormalized: true })
          expect(manager.getSnapshot()).toEqual(snapshot)
          expect(await readFile(filePath)).toEqual(bytes)
        } finally { manager.dispose() }
      }
    })
  }

  test("checks disk before saving even without a watcher and picks up a repair immediately", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)
    await manager.initialize()
    manager.dispose()
    const broken = '{"theme":'
    await writeFile(filePath, broken)
    await expect(manager.writePatch({ theme: "dark" })).rejects.toThrow("repair or rename")
    expect(await readFile(filePath, "utf8")).toBe(broken)
    expect(manager.getSnapshot().warning).toContain("invalid JSON")

    await writeFile(filePath, JSON.stringify({ machineName: "Recovered", theme: "light" }))
    const saved = await manager.writePatch({ codexFollowUp: "queue" })
    expect(saved).toMatchObject({ machineName: "Recovered", theme: "light", codexFollowUp: "queue", warning: null })
    await manager.reload()
    expect((await readAppSettingsSnapshot(filePath))).toEqual(saved)
  })

  test("allows fresh settings after the user moves the damaged original aside", async () => {
    const filePath = await createTempFilePath()
    await writeFile(filePath, "{")
    const manager = new AppSettingsManager(filePath)
    try {
      await manager.initialize()
      await rename(filePath, filePath + ".old")
      await manager.writePatch({ theme: "dark" })
      expect(await readFile(filePath + ".old", "utf8")).toBe("{")
      expect(await readAppSettingsSnapshot(filePath)).toMatchObject({ theme: "dark", warning: null })
    } finally { manager.dispose() }
  })
})

describe("readAppSettingsSnapshot", () => {
  test("returns defaults when the file does not exist", async () => {
    const filePath = await createTempFilePath()
    const snapshot = await readAppSettingsSnapshot(filePath)

    expect(snapshot).toEqual(expectedSettingsSnapshot(filePath))
  })

  test("returns a warning when the file contains invalid json", async () => {
    const filePath = await createTempFilePath()
    await writeFile(filePath, "{not-json", "utf8")

    const snapshot = await readAppSettingsSnapshot(filePath)
    expect(snapshot.browserSettingsMigrated).toBe(false)
    expect(snapshot.warning).toContain("invalid JSON")
  })

  test("migrates legacy Codex settings identically in client and server", async () => {
    const filePath = await createTempFilePath()
    const legacy = {
      model: "gpt-5.6-luna",
      modelOptions: { reasoningEffort: "max", fastMode: false },
      permissionMode: "request",
    }
    await writeFile(filePath, JSON.stringify({ providerDefaults: { codex: legacy } }), "utf8")

    const serverPreference = (await readAppSettingsSnapshot(filePath)).providerDefaults.codex
    expect(serverPreference).toEqual(normalizeClientCodexPreference(legacy))
    expect(serverPreference).toEqual({
      model: "gpt-6-luna",
      modelOptions: { reasoningEffort: "max", fastMode: false },
      permissionMode: "request",
    })
  })
})

describe("AppSettingsManager", () => {
  test("preserves Astra defaults and options after a settings reload", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)
    await manager.initialize()
    const preference = {
      model: "gpt-6.3-astra",
      modelOptions: { reasoningEffort: "ultra" as const, fastMode: true },
      permissionMode: "auto" as const,
    }
    try {
      const saved = await manager.writePatch({ providerDefaults: { codex: preference } })
      expect(saved.providerDefaults.codex).toEqual(preference)
    } finally {
      manager.dispose()
    }
    const restarted = new AppSettingsManager(filePath)
    try {
      await restarted.initialize()
      expect(restarted.getSnapshot().providerDefaults.codex).toEqual(preference)
    } finally {
      restarted.dispose()
    }
  })

  test("creates a settings file with default preferences", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)

    await manager.initialize()

    const payload = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>
    expect(payload).not.toHaveProperty("analyticsEnabled")
    expect(payload).not.toHaveProperty("analyticsUserId")
    expect(manager.getSnapshot()).toEqual(expectedSettingsSnapshot(filePath))

    manager.dispose()
  })

  test("persists the default project across manager restarts", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)
    await manager.initialize()

    try {
      const saved = await manager.writePatch({ defaultProjectId: "developer" })
      expect(saved.defaultProjectId).toBe("developer")
    } finally {
      manager.dispose()
    }

    const restarted = new AppSettingsManager(filePath)
    try {
      await restarted.initialize()
      expect(restarted.getSnapshot().defaultProjectId).toBe("developer")
    } finally {
      restarted.dispose()
    }
  })

  test("clears the default project when patched with null", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)
    await manager.initialize()

    try {
      await manager.writePatch({ defaultProjectId: "developer" })
      const cleared = await manager.writePatch({ defaultProjectId: null })
      expect(cleared.defaultProjectId).toBeNull()
    } finally {
      manager.dispose()
    }

    const restarted = new AppSettingsManager(filePath)
    try {
      await restarted.initialize()
      expect(restarted.getSnapshot().defaultProjectId).toBeNull()
    } finally {
      restarted.dispose()
    }
  })

  test("normalizes an invalid or blank default project to null", async () => {
    const filePath = await createTempFilePath()
    await writeFile(filePath, JSON.stringify({ defaultProjectId: "   " }), "utf8")

    expect((await readAppSettingsSnapshot(filePath)).defaultProjectId).toBeNull()

    await writeFile(filePath, JSON.stringify({ defaultProjectId: 42 }), "utf8")
    expect((await readAppSettingsSnapshot(filePath)).defaultProjectId).toBeNull()
  })

  test("removes legacy analytics preferences and anonymous IDs", async () => {
    const filePath = await createTempFilePath()
    await writeFile(filePath, JSON.stringify({
      analyticsEnabled: true,
      analyticsUserId: "anon_legacy",
    }), "utf8")
    const manager = new AppSettingsManager(filePath)

    await manager.initialize()
    const payload = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>

    expect(payload).not.toHaveProperty("analyticsEnabled")
    expect(payload).not.toHaveProperty("analyticsUserId")
    expect(manager.getSnapshot()).toEqual(expectedSettingsSnapshot(filePath))

    manager.dispose()
  })

  test("removes legacy provider plan-mode preferences", async () => {
    const filePath = await createTempFilePath()
    await writeFile(filePath, JSON.stringify({
      providerDefaults: {
        claude: { planMode: true },
        codex: { planMode: true },
      },
    }), "utf8")
    const manager = new AppSettingsManager(filePath)

    await manager.initialize()
    const payload = JSON.parse(await readFile(filePath, "utf8")) as {
      providerDefaults: Record<string, Record<string, unknown>>
    }

    expect(payload.providerDefaults.claude).not.toHaveProperty("planMode")
    expect(payload.providerDefaults.codex).not.toHaveProperty("planMode")
    expect(manager.getSnapshot()).toEqual(expectedSettingsSnapshot(filePath))

    manager.dispose()
  })

  test("patches expanded settings", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)

    await manager.initialize()

    const snapshot = await manager.writePatch({
      theme: "dark",
      chatSoundId: "glass",
      terminal: { scrollbackLines: 2_500 },
      editor: { preset: "system" },
      providerDefaults: {
        codex: {
          modelOptions: { reasoningEffort: "high", fastMode: true },
        },
      },
    })
    const nextPayload = JSON.parse(await readFile(filePath, "utf8")) as {
      theme: string
      chatSoundId: string
      terminal: { scrollbackLines: number; minColumnWidth: number }
      editor: { preset: string; commandTemplate: string }
      providerDefaults: { codex: { modelOptions: { fastMode: boolean } } }
    }

    expect(snapshot.theme).toBe("dark")
    expect(snapshot.chatSoundId).toBe("glass")
    expect(snapshot.terminal.scrollbackLines).toBe(2_500)
    expect(snapshot.terminal.minColumnWidth).toBe(450)
    expect(snapshot.editor.preset).toBe("system")
    expect(snapshot.editor.commandTemplate).toBe("")
    expect(snapshot.providerDefaults.codex.modelOptions.fastMode).toBe(true)
    expect(nextPayload.theme).toBe("dark")
    expect(nextPayload.chatSoundId).toBe("glass")

    manager.dispose()
  })

  test("persists validated Agent network overrides across manager restarts", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)
    await manager.initialize()

    const saved = await manager.writePatch({
      network: {
        mode: "manual",
        httpProxy: "http://127.0.0.1:7890",
        allProxy: "socks5://127.0.0.1:1080",
        noProxy: ".internal",
      },
    })
    expect(saved.network).toEqual({
      mode: "manual",
      httpProxy: "http://127.0.0.1:7890",
      httpsProxy: "",
      allProxy: "socks5://127.0.0.1:1080",
      noProxy: ".internal,localhost,127.0.0.1,::1",
    })
    manager.dispose()

    const restarted = new AppSettingsManager(filePath)
    await restarted.initialize()
    expect(restarted.getSnapshot().network).toEqual(saved.network)
    restarted.dispose()
  })

  test("rejects credentialed proxy overrides without writing them", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)
    await manager.initialize()

    await expect(manager.writePatch({
      network: {
        mode: "manual",
        httpsProxy: "http://user:secret@127.0.0.1:7890",
      },
    })).rejects.toThrow("cannot contain credentials")
    expect(await readFile(filePath, "utf8")).not.toContain("secret")
    manager.dispose()
  })

  test("uses the system label as a default and persists a sanitized custom machine name", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath, { defaultMachineName: "  Office Mac\n" })

    await manager.initialize()
    expect(manager.getSnapshot().machineName).toBe("Office Mac")

    const snapshot = await manager.writePatch({ machineName: "  Studio\u0000 Mac\n" })
    const payload = JSON.parse(await readFile(filePath, "utf8")) as { machineName: string }

    expect(snapshot.machineName).toBe("Studio Mac")
    expect(payload.machineName).toBe("Studio Mac")

    manager.dispose()
  })

  test("persists the Codex transport default and allows returning to exec", async () => {
    const filePath = await createTempFilePath()
    const manager = new AppSettingsManager(filePath)
    await manager.initialize()
    expect(manager.getSnapshot().codexTransport).toBe("app-server")
    expect((await manager.writePatch({ codexTransport: "exec" })).codexTransport).toBe("exec")
    manager.dispose()

    const restarted = new AppSettingsManager(filePath)
    await restarted.initialize()
    expect(restarted.getSnapshot().codexTransport).toBe("exec")
    expect((await restarted.writePatch({ codexTransport: "app-server" })).codexTransport).toBe("app-server")
    restarted.dispose()
  })
})

test("quick commands preserve independent scope edits and survive a settings reload", async () => {
  const filePath = await createTempFilePath()
  const manager = new AppSettingsManager(filePath)
  await manager.initialize()
  const command = { id: "local", name: "Client Brief", prompt: "Prepare a client update." }
  try {
    await Promise.all([
      manager.writePatch({ quickCommands: { workspaces: { "stable-workspace-id": [command] } } }),
      manager.writePatch({ quickCommands: { global: [] } }),
      manager.writePatch({ theme: "dark" }),
    ])
    await manager.reload()
    const snapshot = await readAppSettingsSnapshot(filePath)
    expect(snapshot.quickCommands).toEqual({ global: [], workspaces: { "stable-workspace-id": [command] } })
    expect(snapshot.theme).toBe("dark")
    await manager.writePatch({ machineName: "Renamed computer" })
    expect((await readAppSettingsSnapshot(filePath)).quickCommands).toEqual(snapshot.quickCommands)
  } finally { manager.dispose() }
})

test("saved stock presets migrate to AGENTS.md on startup and remain migrated after reload", async () => {
  const filePath = await createTempFilePath()
  const defaults = defaultQuickCommands().global
  const legacy = legacyWorkspacePresets.find(item => item.id === "organize-workspace" && item.revision === "1509a26")!
  const saved = { ...defaults[1]!, prompt: legacy.prompt }
  const edited = { ...defaults[2]!, prompt: "Use agent.md for my custom brief." }
  const commands = { global: [edited, saved], workspaces: { workspace: [saved] } }
  await writeFile(filePath, JSON.stringify({ theme: "dark", quickCommands: commands }))
  const manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    const expected = { global: [edited, defaults[1]!], workspaces: commands.workspaces }
    expect(manager.getSnapshot().quickCommands).toEqual(expected)
    expect(JSON.parse(await readFile(filePath, "utf8")).quickCommands).toEqual(expected)
    await manager.writePatch({ machineName: "Test computer" })
    await manager.reload()
    expect((await readAppSettingsSnapshot(filePath)).quickCommands).toEqual(expected)
    expect(manager.getSnapshot().theme).toBe("dark")
  } finally { manager.dispose() }
})

test("Codex HTTPS preference persists without changing proxy settings and rejects invalid writes", async () => {
  const filePath = await createTempFilePath()
  const manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    const before = manager.getSnapshot()
    expect(before.codexApiTransport).toBe("auto")
    const https = await manager.writePatch({ codexApiTransport: "https" })
    expect(https.network).toEqual(before.network)
    expect(https.codexTransport).toBe(before.codexTransport)
    expect((await readAppSettingsSnapshot(filePath)).codexApiTransport).toBe("https")
    const saved = await readFile(filePath, "utf8")
    await expect(manager.writePatch({ codexApiTransport: "websocket" } as never)).rejects.toThrow("Codex connection")
    expect(await readFile(filePath, "utf8")).toBe(saved)
    expect(manager.getSnapshot().codexApiTransport).toBe("https")
    expect((await manager.writePatch({ codexApiTransport: "auto" })).codexApiTransport).toBe("auto")
  } finally { manager.dispose() }
})

test("statistics default off, survive unrelated patches/reload, and reject invalid writes atomically", async () => {
  const filePath = await createTempFilePath(), manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    expect(manager.getSnapshot().showSessionStatistics).toBe(false)
    expect((await manager.writePatch({ showSessionStatistics: true })).showSessionStatistics).toBe(true)
    await manager.writePatch({ theme: "dark" })
    await manager.reload()
    expect((await readAppSettingsSnapshot(filePath)).showSessionStatistics).toBe(true)
    const saved = await readFile(filePath, "utf8")
    await expect(manager.writePatch({ showSessionStatistics: "yes" } as never)).rejects.toThrow("boolean")
    expect(await readFile(filePath, "utf8")).toBe(saved)
    expect(manager.getSnapshot().showSessionStatistics).toBe(true)
    expect((await manager.writePatch({ showSessionStatistics: false })).showSessionStatistics).toBe(false)
  } finally { manager.dispose() }
})


test("debug enrollment epoch persists across reload and rotates only after disabling", async () => {
  const filePath = await createTempFilePath(), manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    expect(manager.getStatisticsEpoch()).toBeNull()
    await manager.writePatch({ showSessionStatistics: true })
    const epoch = manager.getStatisticsEpoch()
    expect(epoch).toBeString()
    await manager.writePatch({ showSessionStatistics: true })
    expect(manager.getStatisticsEpoch()).toBe(epoch)
    const reloaded = new AppSettingsManager(filePath)
    try {
      await reloaded.initialize()
      expect(reloaded.getStatisticsEpoch()).toBe(epoch)
    } finally { reloaded.dispose() }
    await manager.writePatch({ showSessionStatistics: false })
    expect(manager.getStatisticsEpoch()).toBeNull()
    await manager.writePatch({ showSessionStatistics: true })
    expect(manager.getStatisticsEpoch()).not.toBe(epoch)
  } finally { manager.dispose() }
})

 test("send shortcut persists across readers and rejects invalid writes without losing the saved choice", async () => {
  const filePath = await createTempFilePath()
  const manager = new AppSettingsManager(filePath)
  try {
    await manager.initialize()
    await manager.writePatch({ chatSendShortcut: "ctrl-enter", codexFollowUp: "queue" })
    await expect(manager.writePatch({ codexFollowUp: "invalid" } as never)).rejects.toThrow("Invalid Codex")
    expect((await readAppSettingsSnapshot(filePath)).codexFollowUp).toBe("queue")
    expect((await readAppSettingsSnapshot(filePath)).chatSendShortcut).toBe("ctrl-enter")
    await manager.reload()
    expect(manager.getSnapshot().chatSendShortcut).toBe("ctrl-enter")
    await expect(manager.writePatch({ chatSendShortcut: "invalid" } as never)).rejects.toThrow("Invalid chat send shortcut")
    expect((await readAppSettingsSnapshot(filePath)).chatSendShortcut).toBe("ctrl-enter")
    await manager.writePatch({ chatSendShortcut: "enter" })
    expect((await readAppSettingsSnapshot(filePath)).chatSendShortcut).toBe("enter")
  } finally { manager.dispose() }
})
