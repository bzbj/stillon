import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { CodexSources } from "./codex-sources"
import { createChatGPTDiscovery, getCodexCliCommand } from "./codex-cli-command"
import { ProviderCliSettings } from "./provider-cli-settings"

async function fixture(run: (f: Awaited<ReturnType<typeof prepare>>) => Promise<void>) {
  const home = await mkdtemp(path.join(tmpdir(), "codex-sources-"))
  try { await run(await prepare(home)) } finally { await rm(home, { recursive: true, force: true }) }
}
async function prepare(home: string) {
  async function make(directory: string, version: string) {
    const dir = path.join(home, directory)
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, "codex")
    await writeFile(file, "#!/bin/sh\necho codex-cli " + version + "\n", { mode: 0o755 })
    return file
  }
  const external = await make("bin", "4.0.0")
  const native = await make(".local/bin", "1.0.0")
  await mkdir(path.join(home, ".codex/packages/standalone"), { recursive: true })
  const desktop = await make("Codex.app/Contents/Resources", "2.0.0-alpha.1")
  const env = { HOME: home, PATH: [external, native].map(file => path.dirname(file)).join(path.delimiter) }
  const state = { desktop: desktop as string | undefined, blocked: false }
  const create = () => new CodexSources(new ProviderCliSettings(home), async () => env, () => state.blocked, async () => state.desktop, undefined, async () => undefined)
  const command = (service: CodexSources) => getCodexCliCommand(process.platform, { ...service.environment(env) })
  return { home, native, external, desktop, create, command, state, make }
}

const unix = test.skipIf(process.platform === "win32")
unix("auto ranks update support over PATH and version, falls back only while idle and stays sticky across restarts", () =>
  fixture(async ({ native, external, desktop, create, command, make, state }) => {
    const service = create()
    expect(await command(service)).toBe(native)
    expect((await service.list()).candidates.map(c => c.path)).toEqual([native, desktop, external])
    state.blocked = true
    await rm(native)
    expect(await command(service)).toBe(native)
    state.blocked = false
    expect(await command(service)).toBe(desktop)
    expect((await service.list()).fallback).toBe(true)
    await make(".local/bin", "3.0.0")
    expect(await command(create())).toBe(desktop)
    await service.select((await service.list()).automatic)
    expect(await command(create())).toBe(native)
  }))
unix("old profiles preserve PATH winner, explicit App tracks moves and never falls through", () =>
  fixture(async ({ home, external, desktop, create, command, make, state }) => {
    await writeFile(path.join(home, "snapshot.json"), "{}")
    const service = create()
    expect(await command(service)).toBe(external)
    const list = await service.list()
    await service.select(list.candidates.find(c => c.path === desktop)!.id)
    await expect(service.select(list.automatic)).rejects.toThrow()
    state.desktop = await make("updated/Codex.app", "5.0.0")
    expect(await command(create())).toBe(state.desktop)
    state.desktop = undefined
    await expect(command(create())).rejects.toThrow()
    expect((await service.list()).mode).toBe("pinned")
  }))
unix("rejects changed candidates and preserves local overrides", () =>
  fixture(async ({ home, create, native, external, command }) => {
    const settings = new ProviderCliSettings(home)
    await settings.set("codex", external)
    const service = create()
    const original = await service.list()
    expect(original.mode).toBe("custom")
    await writeFile(native, "#!/bin/sh\nexit 1\n")
    await expect(service.select(original.candidates[0]!.id)).rejects.toThrow()
    expect(await command(service)).toBe(external)
  }))

unix("selection revalidates after acquiring the idle lock and preserves the current source on failure", () =>
  fixture(async ({ create, command, external, native }) => {
    const service = create()
    const id = (await service.list()).candidates.find(item => item.path === external)!.id
    await expect(service.select(id, async () => { throw new Error("busy") })).rejects.toThrow("busy")
    await expect(service.select(id, async save => {
      await rm(external)
      await save()
    })).rejects.toThrow("changed")
    expect(await command(create())).toBe(native)
  }))

unix("a damaged automatic launcher is replaced, a missing pinned one stays selected", () =>
  fixture(async ({ create, command, native, external, desktop }) => {
    const service = create()
    expect(await command(service)).toBe(native)
    await writeFile(native, "#!/bin/sh\nexit 1\n")
    expect(await command(service)).toBe(desktop)
    await service.select((await service.list()).candidates.find(item => item.path === external)!.id)
    await rm(external)
    expect(await command(create())).toBe(external)
    expect((await service.list()).candidates.some(item => item.current)).toBe(false)
  }))

unix("ChatGPT pins follow the manifest without saving a versioned path or falling through", () =>
  fixture(async ({ home, make, desktop, command }) => {
    const apps = path.join(home, "Applications")
    const pkg = "Applications/ChatGPT.app/Contents/Resources/codex-cli"
    const first = await make(pkg + "/bin", "1.0.0")
    const manifest = path.join(home, pkg, "codex-package.json")
    const point = (entrypoint: string) => writeFile(manifest, JSON.stringify({ entrypoint }))
    await point("bin/codex")
    const discover = createChatGPTDiscovery("darwin", home, undefined, [apps])
    const settings = new ProviderCliSettings(home)
    const create = () => new CodexSources(settings, async () => ({ HOME: home, PATH: path.dirname(first) }),
      () => false, async () => desktop, undefined, discover)
    const service = create()
    const list = await service.list()
    expect(list.candidates.map(c => c.label).sort()).toEqual(["ChatGPT", "Codex App"])
    const item = list.candidates.find(c => c.label === "ChatGPT")!
    expect(item.updatable).toBe(false)
    await service.select(item.id)
    expect(settings.codex().choice).toEqual({ source: "chatgpt", pinned: true })
    expect(await command(service)).toBe(first)
    const next = await make(pkg + "/updated", "2.0.0")
    await point("updated/codex")
    expect(await command(service)).toBe(next)
    expect(await command(create())).toBe(next)
    await point("../codex")
    await expect(command(service)).rejects.toThrow("ChatGPT")
    await point(first)
    expect(await discover()).toBeUndefined()
    await symlink(desktop, path.join(home, pkg, "outside"))
    await point("outside")
    expect(await discover()).toBeUndefined()
    await rm(manifest)
    const legacy = await make(path.dirname(pkg), "0.9.0")
    expect(await command(service)).toBe(legacy)
  }))
