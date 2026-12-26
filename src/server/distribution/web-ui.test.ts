import { afterEach, expect, test } from "bun:test"
import { generateKeyPairSync, sign } from "node:crypto"
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { gzipSync, gunzipSync } from "node:zlib"
import { canCacheBuildAsset } from "../../shared/public-asset-cache"
import { sha256, type RuntimeBundle } from "./bundle"
import { DesktopWebUI, checkWebUI, desktopWebUI } from "./web-ui"
import {
  MAX_UI_PACK, WEB_UI_CONFIG, readWebUIChannel, readWebUIPack, verifyWebUIRelease, webUIChannel,
  webUISigningBytes, type WebUIRelease,
} from "./web-ui-package"

const key = generateKeyPairSync("ed25519")
const encoded = key.publicKey.export({ type: "spki", format: "der" }).toString("base64")
const host = { version: "1.2.3", revision: "a".repeat(40) }
const root = "https://updates.example.invalid/ui/"
const channel = webUIChannel(root, encoded, host)!
const bundled = "<head></head><body>Desktop</body>"
const origin = "http://127.0.0.1:3210"
const temp: string[] = []

afterEach(async () => {
  for (const directory of temp.splice(0)) await rm(directory, { recursive: true, force: true })
})

function release(sequence: number, pack: Uint8Array | null, patch: Partial<WebUIRelease> = {}) {
  const input = { schema: 1 as const, target: channel.target, sequence, sha256: pack && sha256(pack), size: pack?.length ?? 0, ...patch }
  return { ...input, signature: sign(null, webUISigningBytes(input), key.privateKey).toString("base64") }
}

const asset = (version: number) => "assets/index-" + String(version).padStart(12, "0") + ".js"
async function pack(version = 1, extra: Record<string, string> = {}) {
  const files = { "index.html": `<head></head><div id="stillon-startup-recovery"></div><script type="module" src="/${asset(version)}"></script>UI ${version}`,
    [asset(version)]: `console.log(${version})`, ...extra }
  return new Bun.Archive(Object.fromEntries(Object.entries(files).map(([name, data]) => [name + ".gz", new Blob([gzipSync(data)])]))).bytes()
}

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "web-ui-"))
  temp.push(directory)
  const requests: string[] = []
  let now = 0
  const first = await pack()
  const server = {
    meta: release(1, first), archive: first, offline: false, blocked: false, oversized: false,
    files: {} as RuntimeBundle["files"],
    async publish(sequence: number, bytes: typeof first | null = null) {
      now += 30_000
      this.meta = release(sequence, bytes)
      if (bytes) this.archive = bytes
    },
    async start() {
      const abort = new AbortController()
      const ui = new DesktopWebUI(channel, this, bundled, directory, abort.signal, async (url, options) => {
        requests.push(url)
        expect(options.redirect).toBe("error")
        expect(options.credentials).toBe("omit")
        expect(url).toStartWith(root + channel.target + "/")
        if (this.offline) throw new Error("No network")
        if (url.endsWith("/latest.json")) {
          if (this.oversized) return new Response(" ".repeat(4097))
          return Response.json(this.meta)
        }
        expect(url).toEndWith("/" + this.meta.sha256 + ".tar")
        if (this.blocked) return new Promise((_resolve, reject) => options.signal!.addEventListener("abort", () => reject(new Error("Stopped"))))
        return new Response(this.archive)
      }, () => now)
      await ui.restore()
      function serve(name = "", method = "GET", headers: Record<string, string> = {}) {
        const request = new Request(origin + "/" + name, { method, headers })
        return ui.serve(request, new URL(request.url))
      }
      return { ui, abort, serve, index: (name?: string) => serve(name)!.text() }
    },
    async state() {
      const folder = path.join(directory, "web-ui")
      return path.join(folder, (await readdir(folder))[0]!)
    },
  }
  return { server, requests, directory }
}

test("only a sealed desktop can opt into a fixed HTTPS feed with a pinned Ed25519 public key", async () => {
  const { directory, requests } = await fixture()
  expect(webUIChannel(undefined, undefined, host)).toBeUndefined()
  for (const invalid of [undefined, "http://a.test/", "https://user@a.test/", "https://a.test/path", "https://a.test/?k=1", "https://a.test/#x"]) {
    expect(() => webUIChannel(invalid, encoded, host)).toThrow()
  }
  expect(() => webUIChannel(root, undefined, host)).toThrow()
  expect(() => webUIChannel(root, "bad", host)).toThrow()
  const config = JSON.stringify(channel)
  const manifest = { ...host, files: { [WEB_UI_CONFIG]: { size: config.length, sha256: sha256(config), executable: false } } }
  await mkdir(path.join(directory, "runtime"))
  await writeFile(path.join(directory, WEB_UI_CONFIG), config)
  expect(await readWebUIChannel(directory, manifest)).toEqual(channel)
  await expect(readWebUIChannel(directory, { ...manifest, version: "1.2.4" })).rejects.toThrow()
  await writeFile(path.join(directory, WEB_UI_CONFIG), config.replace("updates", "example"))
  await expect(readWebUIChannel(directory, manifest)).rejects.toThrow()
  expect(await desktopWebUI(path.join(directory, "dist/client"), host.version, new AbortController().signal)).toBeUndefined()
  expect(requests).toHaveLength(0)
})

test("signature covers target, monotonic sequence, size, hash and signed withdrawal", async () => {
  const bytes = await pack()
  const valid = release(1, bytes)
  const otherKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64")
  expect(verifyWebUIRelease(valid, channel)).toEqual(valid)
  expect(() => verifyWebUIRelease(valid, { ...channel, key: otherKey })).toThrow()
  for (const invalid of [null, {}, { ...valid, sequence: 2 }, { ...valid, size: 2 }, { ...valid, sha256: "b".repeat(64) },
    { ...valid, sha256: null, size: 0 }, release(0, bytes), release(1, bytes, { target: channel.target + ".other" }),
    release(4, null, { size: 4 }), release(1, bytes, { size: MAX_UI_PACK + 1 })]) {
    expect(() => verifyWebUIRelease(invalid, channel)).toThrow()
  }
  const withdrawal = release(2, null)
  expect(verifyWebUIRelease(withdrawal, channel)).toEqual(withdrawal)
})

test("only complete UI entry points and generated assets fit in a pack", async () => {
  for (const bytes of [await pack(1, { "index.html": "broken" }), await pack(1, { "assets/script.js": "x" }),
    await pack(1, { "src/server/server.ts": "x" }), await pack(1, { "assets/extra-000000000000.html": "x" }),
    await pack(1, { "index.html": `<head></head><div id="stillon-startup-recovery"></div><script type="module" src="/${asset(2)}"></script>` }),
    await pack(1, { "index.html": "x".repeat(256 * 1024 + 1) })]) {
    await expect(readWebUIPack(bytes, release(1, bytes))).rejects.toThrow()
  }
  const bytes = await pack()
  await expect(readWebUIPack(bytes, release(1, await pack(2)))).rejects.toThrow()
})

test("no startup fetch, concurrent requests share one pack, signed cache restores offline", async () => {
  const { server, requests } = await fixture()
  const { ui, serve, index } = await server.start()
  expect(await index()).toContain("Desktop")
  expect(requests).toBeEmpty()
  const first = { id: channel.target + ".1", bundled: false }
  expect(await Promise.all([ui.check(), ui.check(), ui.check()])).toEqual([first, first, first])
  expect(await ui.check()).toEqual(first)
  expect(requests).toHaveLength(2)
  expect(await index("chat/demo")).toContain("UI 1")
  expect(await index("chat/demo")).toContain('href="?stillon-ui=builtin"')
  expect(await index("chat/demo?stillon-ui=builtin")).toBe(bundled)
  expect(await index("?stillon-ui=builtin")).toBe(bundled)
  expect(await index()).toContain("UI 1")
  const refreshed = serve("index.html", "GET", { "If-None-Match": "*" })!
  expect(refreshed.status).toBe(200)
  expect(refreshed.headers.get("cache-control")).toBe("no-store")
  expect(await refreshed.text()).toContain(first.id)
  expect(serve("assets/unknown.js")).toBeUndefined()
  expect(serve("assets/%2e%2e%2Fattacker")).toBeUndefined()
  expect(serve("favicon.png")).toBeUndefined()
  const script = serve(asset(1), "GET", { "accept-encoding": "br, gzip" })!
  expect(canCacheBuildAsset(new Request(origin + "/" + asset(1)), script.status, script.headers, false)).toBe(true)
  expect(gunzipSync(await script.bytes()).toString()).toBe("console.log(1)")
  expect(await serve(asset(1))!.text()).toBe("console.log(1)")
  expect(await serve(asset(1), "HEAD")!.text()).toBe("")
  server.offline = true
  const restored = await server.start()
  expect(await restored.index()).toContain("UI 1")
  expect(requests).toHaveLength(2)
  await expect(restored.ui.check()).rejects.toThrow()
  expect(await restored.index()).toContain("UI 1")
})

test("old tabs keep lazy assets, older/conflicting releases cannot replace the current UI, withdrawal is durable", async () => {
  const { server, requests } = await fixture()
  const { ui, serve } = await server.start()
  await ui.check()
  await server.publish(2, await pack(2))
  await ui.check()
  expect(await serve(asset(1))!.text()).toBe("console.log(1)")
  const restored = await server.start()
  expect(await restored.serve(asset(1))!.text()).toBe("console.log(1)")
  expect(await restored.index()).toContain("UI 2")
  for (const sequence of [1, 2]) {
    await server.publish(sequence, await pack(3))
    await expect(restored.ui.check()).rejects.toThrow()
  }
  expect(requests.filter(url => url.endsWith(".tar"))).toHaveLength(2)
  await server.publish(3)
  expect(await restored.ui.check()).toEqual({ id: channel.target + ".0", bundled: true })
  expect(await restored.index()).toContain("Desktop")
  const fallback = await server.start()
  await server.publish(2, await pack(2))
  await expect(fallback.ui.check()).rejects.toThrow()
  expect(await fallback.index()).toContain("Desktop")
})

test("failed downloads, invalid content, file name collisions and failed writes keep the last good UI", async () => {
  const { server } = await fixture()
  const { ui, index } = await server.start()
  await ui.check()
  await server.publish(2, await pack(2))
  server.oversized = true
  await expect(ui.check()).rejects.toThrow()
  server.oversized = false
  server.archive[50] ^= 1
  await expect(ui.check()).rejects.toThrow()
  await server.publish(3, await pack(3, { [asset(1)]: "collision" }))
  await expect(ui.check()).rejects.toThrow()
  await server.publish(4, await pack(4))
  server.files["dist/client/" + asset(4)] = { size: 1, executable: false, sha256: sha256("other") }
  await expect(ui.check()).rejects.toThrow()
  expect(await index()).toContain("UI 1")
  expect(await (await server.start()).index()).toContain("UI 1")
  await server.publish(5, await pack(5))
  const state = await server.state()
  await rm(state)
  await mkdir(state)
  await expect(ui.check()).rejects.toThrow()
  expect(await index()).toContain("UI 1")
})

test("damaged archives fall back to built-in without accepting a downgrade, then permit repair", async () => {
  const { server } = await fixture()
  const original = await pack(4)
  await server.publish(4, original)
  await (await server.start()).ui.check()
  const state = await server.state()
  const saved = JSON.parse(await readFile(state, "utf8"))
  saved.current.archive = "broken"
  await writeFile(state, JSON.stringify(saved))
  const restored = await server.start()
  expect(await restored.index()).toContain("Desktop")
  await server.publish(3, await pack(3))
  await expect(restored.ui.check()).rejects.toThrow()
  server.meta = saved.current.release
  server.archive = original
  await restored.ui.check()
  expect(await restored.index()).toContain("UI 4")
})

test("a linked cache directory cannot redirect update writes", async () => {
  const { directory, server } = await fixture()
  const other = path.join(directory, "other")
  await mkdir(other)
  await symlink(other, path.join(directory, "web-ui"), "junction")
  const { ui } = await server.start()
  await expect(ui.check()).rejects.toThrow()
  expect(await readdir(other)).toBeEmpty()
})

test("shutdown aborts pending web requests without a partial activation", async () => {
  const { directory, requests, server } = await fixture()
  const { ui, abort, index } = await server.start()
  server.blocked = true
  const pending = ui.check()
  for (let i = 0; i < 100 && requests.length < 2; i++) await Bun.sleep(2)
  abort.abort()
  await expect(pending).rejects.toThrow()
  expect(await index()).toContain("Desktop")
  expect(await readdir(directory)).toBeEmpty()
})

test("a check accepts only owner requests with a matching origin and no arguments", async () => {
  const { server, requests } = await fixture()
  const { ui } = await server.start()
  const local = { kind: "local" as const }
  const remote = { kind: "remote" as const, ownerId: "owner" }
  const post = (from = origin, body = "{}", query = "") => new Request(origin + "/api/web-ui/check" + query,
    { method: "POST", body, headers: { Origin: from, "Content-Type": "application/json", "Content-Length": String(body.length) } })
  for (const ingress of [{ kind: "external" as const }, { ...remote, actorId: "other" }, { ...remote, workspaceId: "shared" }]) {
    expect((await checkWebUI(post(), ingress, ui, false)).status).toBe(403)
  }
  expect((await checkWebUI(post("https://other.test"), local, ui, false)).status).toBe(403)
  expect((await checkWebUI(post(), local, ui, true)).status).toBe(403)
  expect((await checkWebUI(post(origin, '{"url":"https://other.test"}'), local, ui, false)).status).toBe(400)
  expect((await checkWebUI(post(origin, "{}", "?version=123"), remote, ui, false)).status).toBe(400)
  expect((await checkWebUI(new Request(origin), local, ui, false)).status).toBe(405)
  expect(await (await checkWebUI(post(), local, undefined, false)).json()).toEqual({ enabled: false })
  expect(requests).toBeEmpty()
  const applied = await (await checkWebUI(post(), remote, ui, true)).json()
  expect(applied).toEqual({ enabled: true, id: channel.target + ".1", bundled: false })
  expect(await (await checkWebUI(post(), local, ui, false)).json()).toEqual(applied)
  expect(requests).toHaveLength(2)
})
