import { createHash } from "node:crypto"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import path from "node:path"

// dist.integrity for @openai/codex@<version>-<platform>-<arch>.
// Review the version and all four hashes together. Never trust a mirror's metadata.
export const managedVersion = "0.179.0"
const integrity: Record<string, string> = {
  "darwin-arm64": "JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg==",
  "darwin-x64": "k0UcN5+YNcOD7MsRSP8mhhKRid82/rRrsIRgEmxRv2rm6pek7rOQVFe7uwWyCLpQPQt+H2xpKC+u1oYSHaNSkQ==",
  "win32-arm64": "qD1noukqopmXQG7PXztLkEGFQGVZGck+AsR5wOgyzHL3nmSHzTkD58IEh1eFwHCOuj4fYcTdLDno6lqc1d51hQ==",
  "win32-x64": "+5PWoSzczP4pq5IiBTSSyQme0kbpYBRYqKbpZ8lxkH3InEa93WlHhYEAJ/yWem1zE2/YboHeF4hgoSC8Aj+mdg==",
}

export function codexPackage(platform: string, arch: string) {
  const key = `${platform}-${arch}`
  const digest = integrity[key]
  if (!digest) throw new Error("No StillOn Codex package for this system.")
  const target = (arch === "arm64" ? "aarch64" : "x86_64") + (platform === "win32" ? "-pc-windows-msvc" : "-apple-darwin")
  return {
    digest, archive: `@openai/codex/-/codex-${managedVersion}-${key}.tgz`,
    binary: path.join("package", "vendor", target, "bin", platform === "win32" ? "codex.exe" : "codex"),
  }
}

export async function installCodex(dataDir: string, mirror: boolean, activate: (file: string) => Promise<void>) {
  const pkg = codexPackage(process.platform, process.arch)
  const registry = mirror ? "https://registry.npmmirror.com" : "https://registry.npmjs.org"
  const response = await fetch(`${registry}/${pkg.archive}`, { signal: AbortSignal.timeout(240_000) })
  if (!response.ok || !response.body) throw new Error("Codex download failed. Check your connection or try another source.")
  const hash = createHash("sha512")
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 320 * 1024 ** 2) throw new Error("Unexpected Codex download size.")
    hash.update(chunk)
    chunks.push(chunk)
  }
  if (hash.digest("base64") !== pkg.digest) throw new Error("Codex integrity check failed. Nothing was installed.")
  const root = path.join(dataDir, "engines", "codex")
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(path.join(root, managedVersion + "-"))
  try {
    await new Bun.Archive(Buffer.concat(chunks)).extract(dir)
    await activate(path.join(dir, pkg.binary))
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}
