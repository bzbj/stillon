import { createHmac, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { realpath, stat } from "node:fs/promises"
import path from "node:path"
import type { CodexSourcesStatus } from "../shared/codex-sources"
import { environmentPath, findCliExecutable, withEnvironmentPath } from "./cli-environment"
import { chatGPTCodex, codexResolver, desktopCodex } from "./codex-cli-command"
import { inspectCliInstallation, newerCliVersion, npmUpdateCommand, runCli } from "./provider-cli-installation"
import type { ProviderCliSettings } from "./provider-cli-settings"

const desktop = "desktop"
async function fingerprint(file: string) {
  const info = await stat(file).catch(() => undefined)
  return info && JSON.stringify([file, info.ino, info.size, info.mtimeMs])
}
export async function discoverSources(env: NodeJS.ProcessEnv, discover = desktopCodex, discoverChatGPT = chatGPTCodex) {
  const [app, chat] = await Promise.all([discover(), discoverChatGPT()])
  const files = new Map<string, string>()
  for (const directory of environmentPath(env).split(path.delimiter)) {
    if (!path.isAbsolute(directory.replace(/^"|"$/gu, ""))) continue
    const file = findCliExecutable("codex", withEnvironmentPath(env, directory))
    if (!file) continue
    const actual = await realpath(file).catch(() => file)
    if (!files.has(actual)) files.set(actual, file)
  }
  if (app) files.set(await realpath(app).catch(() => app), app)
  if (chat) files.set(await realpath(chat).catch(() => chat), chat)
  const results = await Promise.all([...files.values()].map(async file => {
    const environment = { ...env, CODEX_EXECUTABLE: file }
    const info = await inspectCliInstallation("codex", environment)
    if (!info.version || info.damaged) return
    const bundled = file === app || file === chat
    if (!bundled) await runCli(file, ["app-server", "--help"], environment, 4000)
    const updatable = !!info.method && (info.method.kind !== "npm" ||
      !!await npmUpdateCommand(env, info.method.prefix, "codex", info.version).catch(() => false))
    return { source: file === app ? desktop : file === chat ? "chatgpt" : file, path: file, identity: info.identity,
      label: file === app ? "Codex App" : file === chat ? "ChatGPT" : info.label, version: info.version, updatable,
      rank: updatable ? 0 : bundled ? 1 : 2 }
  }).map(result => result.catch(() => undefined)))
  return results.filter(item => item !== undefined)
}

export class CodexSources {
  private readonly key = randomBytes(32)
  private pending?: Promise<string | undefined>
  private readonly legacy: boolean
  private verified?: string
  constructor(private settings: ProviderCliSettings, private refresh: () => Promise<NodeJS.ProcessEnv>,
    private blocked: () => boolean, private discover = desktopCodex, private active = () => false,
    private discoverChatGPT = chatGPTCodex) {
    const dir = path.dirname(settings.filePath)
    this.legacy = ["snapshot.json", "settings.json"].some(file => existsSync(path.join(dir, file)))
  }
  environment(env: NodeJS.ProcessEnv) {
    const result = this.settings.environment(env)
    // A symbol survives environment spreads without exporting a control variable to subprocesses.
    return Object.assign(result, { [codexResolver]: () => this.resolve(result) })
  }
  private resolve(env: NodeJS.ProcessEnv) {
    this.pending ??= this.choose(env).finally(() => { this.pending = undefined })
    return this.pending
  }
  private async choose(env: NodeJS.ProcessEnv) {
    const state = this.settings.codex()
    const old = state.choice
    if (state.codex) return state.codex
    const file = old?.source === desktop ? await this.discover() :
      old?.source === "chatgpt" ? await this.discoverChatGPT() : old?.source
    if (old?.pinned) {
      if (!file) throw new Error(`Selected ${old.source === "chatgpt" ? "ChatGPT" : "Codex App"} is unavailable. Choose another source in Settings.`)
      return file
    }
    if (file && (this.blocked() || (this.verified && this.verified === await fingerprint(file) && findCliExecutable(file)))) return file
    const fresh = await this.refresh()
    const search = { ...env, PATH: fresh.PATH }
    const candidates = await discoverSources(search, this.discover, this.discoverChatGPT)
    const previous = candidates.find(item => item.source === old?.source)
    const selected = previous ?? (!old && this.legacy ? candidates[0] : candidates.sort((a, b) => a.rank - b.rank)[0])
    if (!selected) {
      if (findCliExecutable("codex", search)) throw new Error("No compatible Codex CLI is available. Check the installation in Settings.")
      return undefined
    }
    if (!previous) {
      if (this.blocked() || (old && this.active())) {
        throw new Error("Wait for active work to finish before switching Codex sources.")
      }
      await this.settings.select({ source: selected.source, pinned: false, fallback: !!old }, JSON.stringify(state))
    }
    this.verified = await fingerprint(selected.path)
    return selected.path
  }
  private async inspect(selecting: boolean) {
    const env = await this.refresh()
    if (!env.CODEX_EXECUTABLE?.trim() && !selecting && !this.settings.codex().choice?.pinned) {
      try { await this.resolve(env) }
      catch { /* Keep the selector available for recovery when no CLI passes validation. */ }
    }
    const state = this.settings.codex()
    const expected = JSON.stringify(state)
    const id = (key: string) => createHmac("sha256", this.key).update(JSON.stringify([expected, key])).digest("hex")
    const items = (await discoverSources(env, this.discover, this.discoverChatGPT)).sort((a, b) => a.rank - b.rank)
    const mode = env.CODEX_EXECUTABLE?.trim() ? "environment" : state.codex ? "custom" : state.choice?.pinned ? "pinned" : "auto"
    const current = items.find(item => state.codex ? item.path === state.codex :
      mode === "environment" ? item.path === env.CODEX_EXECUTABLE : item.source === state.choice?.source)
    const automatic = id("auto:" + (items[0]?.identity ?? ""))
    return { env, expected, id, items, mode, current, automatic, state } as const
  }
  async select(token: string, commit: (save: () => Promise<void>) => Promise<void> = save => save()) {
    const { env, expected, id, items, automatic } = await this.inspect(true)
    if (env.CODEX_EXECUTABLE?.trim()) throw new Error("The host environment controls this CLI.")
    const selected = token === automatic ? items[0] : items.find(item => id(item.identity) === token)
    if (token === automatic && !selected) {
      await commit(() => this.settings.select(undefined, expected))
      this.verified = undefined
      return
    }
    if (!selected) throw new Error("CLI changed or unavailable.")
    const checked = await fingerprint(selected.path)
    await commit(async () => {
      if (!checked || await fingerprint(selected.path) !== checked) throw new Error("CLI changed during selection.")
      await this.settings.select({ source: selected.source, pinned: token !== automatic }, expected)
      this.verified = checked
    })
  }
  async list(): Promise<CodexSourcesStatus> {
    const { mode, automatic, state, items, current, id } = await this.inspect(false)
    return { mode, automatic, fallback: state.choice?.fallback, candidates: items.map(item => ({
      id: id(item.identity), label: item.label, path: item.path, version: item.version,
      current: item === current, updatable: item.updatable, newer: !!current && newerCliVersion(item.version, current.version),
    })) }
  }
}
