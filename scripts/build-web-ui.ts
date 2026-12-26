import { sign } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { parseArgs } from "node:util"
import { gzipSync } from "node:zlib"
import { bundleFiles, sha256, verifyBundle, type RuntimeBundle } from "../src/server/distribution/bundle"
import {
  isWebUIAsset, readWebUIChannel, readWebUIPack, verifyWebUIRelease, webUISigningBytes,
} from "../src/server/distribution/web-ui-package"
import { isGeneratedBuildAssetPath } from "../src/shared/public-asset-cache"

// A WebUI release must be deployable on an otherwise unchanged desktop. Do
// not accidentally publish a UI depending on a co-developed server or protocol.
async function checkHost(host: RuntimeBundle) {
  for (const name of ["package.json", "bun.lock"]) {
    if (host.files[name]?.sha256 !== sha256(await readFile(name))) throw new Error(`Desktop change: ${name}`)
  }
  for (const root of ["src/shared", "src/server", "bin"]) {
    const local = await bundleFiles(root)
    const packaged = Object.keys(host.files).filter(name => name.startsWith(root + "/")).map(name => name.slice(root.length + 1))
    for (const name of new Set([...Object.keys(local), ...packaged])) {
      const full = root + "/" + name
      if (!/\.test\.tsx?$/.test(name) && host.files[full]?.sha256 !== local[name]?.sha256) throw new Error(`Desktop change: ${full}`)
    }
  }
}

async function buildPack(host: RuntimeBundle) {
  await checkHost(host)
  const prefix = "dist/client/"
  const files = await bundleFiles(prefix)
  const manifest = JSON.parse(await readFile(prefix + "public-build-assets.json", "utf8"))
  if (manifest.version !== 1 || manifest.build !== sha256(JSON.stringify(manifest.assets))) throw new Error("Invalid Vite build inventory")
  const entries: Record<string, Blob> = {}
  const workers = new Set<string>(), references = new Set<string>()
  const builtIn = Object.keys(host.files).filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length))
  for (const name of new Set([...Object.keys(files), ...builtIn, ...Object.keys(manifest.assets)])) {
    if (name.endsWith(".gz") || name.endsWith(".br") || name === "public-build-assets.json" || name === ".vite/manifest.json") continue
    const old = host.files[prefix + name]
    if (!name.startsWith("assets/") && name !== "index.html") {
      if (!files[name] || old?.sha256 !== files[name].sha256) throw new Error(`Public file change requires an installer: ${name}`)
      continue
    }
    if (!files[name] && !Object.hasOwn(manifest.assets, name)) continue // superseded host chunk
    if (!files[name] || (name !== "index.html" && !isWebUIAsset(name))) throw new Error(`Unexpected or missing UI file: ${name}`)
    const data = await readFile(prefix + name)
    if (isGeneratedBuildAssetPath(name) && manifest.assets[name]?.sha256 !== sha256(data)) throw new Error(`Unverified Vite asset: ${name}`)
    if (name.startsWith("assets/") && !isGeneratedBuildAssetPath(name)) workers.add(name)
    if (name.endsWith(".js")) {
      for (const [, worker] of data.toString().matchAll(/\/(assets\/(?:legacyWord|table)\.worker-[a-zA-Z0-9_-]{8}\.js)/g)) references.add(worker)
    }
    if (old && name !== "index.html" && old.sha256 !== sha256(data)) throw new Error(`Reused asset name: ${name}`)
    entries[name + ".gz"] = new Blob([gzipSync(data, { level: 9 })])
  }
  if (workers.size !== references.size || [...references].some(name => !workers.has(name))) throw new Error("Missing or unexpected WebUI worker")
  return new Bun.Archive(entries).bytes()
}

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { host: { type: "string" }, sequence: { type: "string" }, withdraw: { type: "boolean" } },
})
const sequence = Number(values.sequence)
if (!values.host || !Number.isSafeInteger(sequence) || sequence < 1 || String(sequence) !== values.sequence) {
  throw new Error("Use --host <verified desktop payload> --sequence <increasing integer> [--withdraw] with the private key on stdin")
}

const host = await verifyBundle(values.host)
const channel = await readWebUIChannel(values.host, host)
if (!channel) throw new Error("No WebUI channel on this desktop")
const pack = values.withdraw ? null : await buildPack(host)
const release = { schema: 1 as const, target: channel.target, sequence, sha256: pack && sha256(pack), size: pack?.byteLength ?? 0 }
if (pack) await readWebUIPack(pack, { ...release, signature: "" })
const signature = sign(null, webUISigningBytes(release), await Bun.stdin.text()).toString("base64")
const signed = verifyWebUIRelease({ ...release, signature }, channel)
const output = path.join("dist/web-ui", channel.target, String(sequence))
await mkdir(output, { recursive: true })
if (pack) await writeFile(path.join(output, release.sha256 + ".tar"), pack, { flag: "wx" })
await writeFile(path.join(output, "latest.json"), JSON.stringify(signed) + "\n", { flag: "wx" })
console.log(`Verified WebUI ${sequence} (${release.size} bytes) for ${channel.target} in ${output}`)
