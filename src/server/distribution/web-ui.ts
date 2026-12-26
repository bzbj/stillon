import { lstat, mkdir, readFile } from "node:fs/promises"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { isGeneratedBuildAssetPath, PUBLIC_BUILD_ASSET_HEADER } from "../../shared/public-asset-cache"
import type { Ingress } from "../connect/ingress"
import { IMMUTABLE_ASSET_CACHE_CONTROL } from "../static-assets"
import { assertPlainDirectory, atomicJson, exists, json } from "../updater/files"
import { updateRoot, updateTarget } from "../updater/model"
import { BUNDLE_FILE, sha256, validateBundle, type RuntimeBundle } from "./bundle"
import {
  MAX_UI_PACK, WEB_UI_CONFIG, readWebUIChannel, readWebUIPack, verifyWebUIRelease,
  type WebUIChannel, type WebUIContent, type WebUIRelease,
} from "./web-ui-package"

type Cached = { release: WebUIRelease; archive: string }
type Generation = { cached: Cached; content?: WebUIContent }
const noStore = { "Cache-Control": "no-store" }
const CHECK_INTERVAL_MS = 15_000

type FetchUI = (url: string, options: RequestInit) => Promise<Response>
async function download(url: string, limit: number, signal: AbortSignal, fetcher: FetchUI = fetch) {
  const response = await fetcher(url, {
    signal, credentials: "omit", redirect: "error",
    headers: { "Accept-Encoding": "identity", "Cache-Control": "no-cache" },
  })
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel()
    throw new Error("WebUI download unavailable")
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const bytes of response.body) {
    size += bytes.byteLength
    if (size > limit) throw new Error("WebUI download exceeds limit")
    chunks.push(bytes)
  }
  return Buffer.concat(chunks, size)
}

export class DesktopWebUI {
  private current?: Generation
  private previous?: Generation
  private highest?: WebUIRelease
  private checking?: Promise<void>
  private checkedAt = -Infinity
  private readonly state: string

  constructor(private channel: WebUIChannel, private bundle: Pick<RuntimeBundle, "files">, private index: string,
    private root: string, private shutdown: AbortSignal, private transport?: FetchUI, private now = () => performance.now()) {
    this.state = path.join(root, "web-ui", sha256(JSON.stringify(channel)) + ".json")
  }

  private async generation(cached: Cached): Promise<Generation> {
    const release = verifyWebUIRelease(cached.release, this.channel)
    if (release.sha256 === null && cached.archive === "") return { cached }
    const content = await readWebUIPack(Buffer.from(cached.archive, "base64"), release)
    for (const [name, asset] of content.assets) {
      const packaged = this.bundle.files["dist/client/" + name]
      if (packaged && packaged.sha256 !== asset.digest) throw new Error("Cannot replace a built-in asset")
    }
    return { cached, content }
  }

  // Disk is only a cache. Recheck signatures, target and bytes on every boot.
  async restore() {
    try {
      await assertPlainDirectory(this.root)
      await assertPlainDirectory(path.dirname(this.state))
      const stat = await lstat(this.state)
      if (!stat.isFile() || stat.size > 3 * MAX_UI_PACK) return
      const state = await json<{ current: Cached; previous?: Cached }>(this.state)
      this.highest = verifyWebUIRelease(state.current.release, this.channel)
      this.current = await this.generation(state.current)
      if (this.current.content && state.previous && state.previous.release.sequence < this.highest.sequence) {
        this.previous = await this.generation(state.previous)
      }
    } catch { /* A missing or damaged cache must never block the bundled app. */ }
  }

  private async pull() {
    const signal = AbortSignal.any([this.shutdown, AbortSignal.timeout(25_000)])
    const directory = this.channel.root + this.channel.target + "/"
    const metadata = await download(directory + "latest.json", 4096, signal, this.transport)
    const release = verifyWebUIRelease(JSON.parse(metadata.toString()), this.channel)
    if (this.highest) {
      if (release.sequence < this.highest.sequence || (release.sequence === this.highest.sequence &&
          release.sha256 !== this.highest.sha256)) throw new Error("Stale or conflicting WebUI release")
      if (release.sequence === this.current?.cached.release.sequence) return
    }
    const archive = release.sha256 === null ? "" :
      (await download(directory + release.sha256 + ".tar", release.size, signal, this.transport)).toString("base64")
    const next = await this.generation({ release, archive })
    for (const [name, asset] of next.content?.assets ?? []) {
      for (const prior of [this.current, this.previous]) {
        const known = prior?.content?.assets.get(name)
        if (known && known.digest !== asset.digest) throw new Error("Cannot reuse a cached asset name")
      }
    }
    // A signed withdrawal restores the built-in UI. Ordinary upgrades retain
    // a complete previous generation for tabs still loading lazy modules.
    const previous = next.content && this.current?.content ? this.current : undefined
    signal.throwIfAborted()
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await assertPlainDirectory(this.root)
    const cache = path.dirname(this.state)
    await mkdir(cache, { recursive: true, mode: 0o700 })
    await assertPlainDirectory(cache)
    signal.throwIfAborted()
    await atomicJson(this.state, { current: next.cached, previous: previous?.cached })
    this.previous = previous
    this.current = next
    this.highest = release
  }

  async check() {
    if (this.now() - this.checkedAt >= CHECK_INTERVAL_MS) {
      await (this.checking ??= this.pull().then(() => { this.checkedAt = this.now() })
        .finally(() => { this.checking = undefined }))
    }
    return { id: this.id(), bundled: !this.current?.content }
  }

  private id() {
    return this.channel.target + "." + (this.current?.content ? this.current.cached.release.sequence : 0)
  }

  serve(request: Request, url: URL) {
    if (request.method !== "GET" && request.method !== "HEAD") return
    const head = request.method === "HEAD"
    let name: string
    try { name = decodeURIComponent(url.pathname).replace(/^\/+/, "") } catch { return }
    if (/[\\\0]/.test(name) || name.split("/").includes("..")) return
    if (name.startsWith("assets/")) {
      // Built-ins always use the normal server, including its range support.
      if (this.bundle.files["dist/client/" + name]) return
      const source = this.current?.content?.assets.has(name) ? this.current : this.previous
      const asset = source?.content?.assets.get(name)
      if (!asset) return
      const gzip = /(?:^|,)\s*gzip\s*(?:,|$)/i.test(request.headers.get("accept-encoding") ?? "")
      const data = gzip ? asset.gzip : gunzipSync(asset.gzip, { maxOutputLength: asset.size })
      const headers = new Headers({
        "Content-Type": Bun.file(name).type, "Content-Length": String(data.byteLength),
        "X-Content-Type-Options": "nosniff", Vary: "Accept-Encoding", ...noStore,
      })
      if (gzip) headers.set("Content-Encoding", "gzip")
      if (isGeneratedBuildAssetPath(name)) {
        headers.set("Cache-Control", IMMUTABLE_ASSET_CACHE_CONTROL)
        headers.set(PUBLIC_BUILD_ASSET_HEADER, source!.cached.release.sha256 + ":" + sha256(data))
      }
      return new Response(head ? null : data, { headers })
    }
    if (name !== "index.html" && (name === "assets" || path.posix.extname(name) || this.bundle.files["dist/client/" + name])) return
    // The recovery URL is also the installer's byte-for-byte baseline.
    const index = this.current?.content?.index ?? this.index
    const html = url.searchParams.get("stillon-ui") === "builtin" ? this.index :
      index.replace("<head>", `<head><meta name="stillon-web-ui" content="${this.id()}">`)
    // Never answer a new navigation with a previous index's timestamp ETag.
    return new Response(head ? null : html, { headers: { ...noStore, "Content-Type": "text/html; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(html)), "X-Content-Type-Options": "nosniff" } })
  }
}

export async function desktopWebUI(distDir: string, version: string, shutdown: AbortSignal) {
  const directory = path.resolve(distDir, "../..")
  try {
    if (!await exists(path.join(directory, WEB_UI_CONFIG))) return
    const bundle = validateBundle(await json(path.join(directory, BUNDLE_FILE)), { ...updateTarget(), tag: version })
    const channel = await readWebUIChannel(directory, bundle)
    if (!channel) return
    const ui = new DesktopWebUI(channel, bundle, await readFile(path.join(distDir, "index.html"), "utf8"), updateRoot(), shutdown)
    await ui.restore()
    return ui
  } catch {
    console.warn("[stillon] WebUI updates unavailable. Using the bundled interface.")
    return
  }
}

// Invoked after validateIngress, workspace scoping and local authentication.
// No arguments and no links to installer, shell, agent or chat operations.
export async function checkWebUI(request: Request, ingress: Ingress, ui: DesktopWebUI | undefined, trustProxy: boolean) {
  const result = (status: number, value: object) => Response.json(value, { status, headers: noStore })
  if (request.method !== "POST") return result(405, { error: "POST_ONLY" })
  const url = new URL(request.url)
  const owner = ingress.kind === "local" ? !trustProxy :
    ingress.kind === "remote" && !ingress.workspaceId && (!ingress.actorId || ingress.actorId === ingress.ownerId)
  if (!owner || request.headers.get("origin") !== url.origin) return result(403, { error: "OWNER_ONLY" })
  if (url.search || request.headers.get("content-type") !== "application/json" ||
      request.headers.get("content-length") !== "2" || await request.text() !== "{}") return result(400, { error: "BAD_REQUEST" })
  if (!ui) return result(200, { enabled: false })
  try { return result(200, { enabled: true, ...await ui.check() }) }
  catch { return result(503, { error: "WEB_UI_UNAVAILABLE" }) }
}
