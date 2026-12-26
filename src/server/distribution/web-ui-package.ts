import { createPublicKey, verify } from "node:crypto"
import { lstat, readFile } from "node:fs/promises"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { isGeneratedBuildAssetPath } from "../../shared/public-asset-cache"
import { sha256, validateBundlePath, type RuntimeBundle } from "./bundle"

export const WEB_UI_CONFIG = "runtime/web-ui.json"
export const MAX_UI_PACK = 12 * 1024 * 1024
const MAX_UI_BYTES = 32 * 1024 * 1024

export interface WebUIChannel {
  schema: 1
  root: string
  key: string
  target: string
}

export interface WebUIRelease {
  schema: 1
  target: string
  sequence: number
  sha256: string | null
  size: number
  signature: string
}

export function publicKey(key: string) {
  const der = Buffer.from(key, "base64")
  const result = createPublicKey({ key: der, format: "der", type: "spki" })
  if (result.asymmetricKeyType !== "ed25519" || result.export({ type: "spki", format: "der" }).toString("base64") !== key) {
    throw new Error("Expected an Ed25519 SPKI public key")
  }
  return result
}

// Build inputs only. No runtime environment, remote metadata or request can
// select a feed, compatibility target or trusted key.
export function webUIChannel(root: string | undefined, key: string | undefined, host: Pick<RuntimeBundle, "version" | "revision">): WebUIChannel | undefined {
  if (root === undefined && key === undefined) return
  if (!root || !key) throw new Error("Both a WebUI feed and its public key are required")
  const url = new URL(root)
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.href !== root ||
      !/^\/(?:[a-zA-Z0-9._-]+\/)*$/.test(url.pathname)) throw new Error("Expected an absolute HTTPS WebUI feed directory")
  publicKey(key)
  return { schema: 1, root, key, target: `${host.version}-${host.revision}` }
}

export async function readWebUIChannel(directory: string, host: Pick<RuntimeBundle, "revision" | "version" | "files">) {
  const metadata = host.files[WEB_UI_CONFIG]
  if (!metadata) return
  const file = path.join(directory, WEB_UI_CONFIG)
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size !== metadata.size || stat.size > 4096) throw new Error("Invalid WebUI configuration")
  const bytes = await readFile(file)
  if (sha256(bytes) !== metadata.sha256) throw new Error("WebUI configuration changed")
  const config = JSON.parse(bytes.toString())
  const channel = webUIChannel(config.root, config.key, host)
  if (!channel || config.schema !== channel.schema || config.target !== channel.target) throw new Error("Incompatible WebUI configuration")
  return channel
}

export function webUISigningBytes(release: Omit<WebUIRelease, "signature">) {
  return Buffer.from(JSON.stringify(["stillon-web-ui-v1", release.target, release.sequence, release.sha256, release.size]))
}

export function verifyWebUIRelease(value: unknown, channel: WebUIChannel) {
  const release = value as WebUIRelease
  if (!release || release.schema !== 1 || release.target !== channel.target ||
      !Number.isSafeInteger(release.sequence) || release.sequence < 1 ||
      !Number.isSafeInteger(release.size) || release.size > MAX_UI_PACK ||
      (release.sha256 === null ? release.size !== 0 : typeof release.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(release.sha256) || release.size < 1) ||
      typeof release.signature !== "string" || !/^[a-zA-Z0-9+/]{86}==$/.test(release.signature) ||
      !verify(null, webUISigningBytes(release), publicKey(channel.key), Buffer.from(release.signature, "base64"))) {
    throw new Error("Invalid or incompatible WebUI release")
  }
  return release
}

// No runtime files, maps, server-side modules, loose HTML or public directory
// overrides. Vite's two worker scripts use its native 8-character hash.
export function isWebUIAsset(name: string) {
  return /^assets\/[a-zA-Z0-9_.-]+\.(?:js|mjs|css|woff2)$/.test(name) &&
    (isGeneratedBuildAssetPath(name) || /^assets\/(?:legacyWord|table)\.worker-[a-zA-Z0-9_-]{8}\.js$/.test(name))
}

export type WebUIAsset = { gzip: Uint8Array<ArrayBuffer>; digest: string; size: number }
export type WebUIContent = { index: string; assets: Map<string, WebUIAsset> }

// Each member of the tar is already gzip encoded. Keep these representations
// in memory, never extract untrusted paths or serve mutable files from disk.
export async function readWebUIPack(bytes: Uint8Array, release: WebUIRelease) {
  if (bytes.byteLength !== release.size || bytes.byteLength > MAX_UI_PACK || sha256(bytes) !== release.sha256) {
    throw new Error("WebUI download integrity check failed")
  }
  const entries = await new Bun.Archive(bytes).files()
  if (entries.size > 512) throw new Error("Too many WebUI files")
  const assets = new Map<string, WebUIAsset>()
  let index = "", remaining = MAX_UI_BYTES
  for (const [entry, file] of entries) {
    const name = validateBundlePath(entry).slice(0, -3)
    if (!entry.endsWith(".gz") || (name !== "index.html" && !isWebUIAsset(name)) ||
        remaining < 1 || file.size > MAX_UI_PACK) throw new Error("Unexpected WebUI file")
    const gzip = await file.bytes()
    const data = gunzipSync(gzip, { maxOutputLength: name === "index.html" ? Math.min(remaining, 256 * 1024) : remaining })
    if (!data.byteLength) throw new Error("Empty WebUI file")
    remaining -= data.byteLength
    if (name === "index.html") index = new TextDecoder("utf-8", { fatal: true }).decode(data)
    else assets.set(name, { gzip, digest: sha256(data), size: data.byteLength })
  }
  const recovery = '<div id="stillon-startup-recovery">'
  if (!index.includes("<head>") || !index.includes(recovery) || index.includes('name="stillon-web-ui"') ||
      !/<script type="module"[^>]* src="\/assets\/[^"]+\.js"/.test(index)) throw new Error("Missing WebUI entry point")
  for (const [, name] of index.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) {
    if (!assets.has(name)) throw new Error("Missing WebUI resource")
  }
  // Keep a recovery route on the static loading screen even if both the
  // updated entry and its startup script fail before React can render.
  index = index.replace(recovery, recovery + '<a href="?stillon-ui=builtin">Open bundled interface</a>')
  return { index, assets }
}
