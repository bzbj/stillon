import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { AccessLease } from "../shared/connect"
import { newDeviceKeys, randomId, signLease } from "./connect/crypto"
import type { ProjectTreeResponse } from "../shared/project-tree"
import { hasCommand } from "./process-utils"
import { startStillOnServer, type StartStillOnServerOptions } from "./server"

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture(connectOptions?: (temp: string, dataDir: string) => Promise<StartStillOnServerOptions["connect"]>) {
  const temp = await mkdtemp(path.join(tmpdir(), "stillon-project-tree-"))
  cleanups.push(() => rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, "workspace")
  await mkdir(root)
  const dataDir = path.join(temp, "data")
  const connect = await connectOptions?.(temp, dataDir)
  const server = await startStillOnServer({ dataDir, port: 0, openBrowser: false, discoveryHome: temp, connect })
  cleanups.push(() => server.stop())
  const project = await server.store.openProject(root, "Project")
  const origin = `http://127.0.0.1:${server.port}`
  const route = `${origin}/api/projects/${project.id}/tree`
  const request = (directory = "") => fetch(`${route}?${new URLSearchParams({ path: directory })}`)
  const listing = async (directory = "") => {
    const result = await request(directory)
    expect(result.status).toBe(200)
    return await result.json() as ProjectTreeResponse
  }
  const names = async (directory = "") => (await listing(directory)).entries.map(entry => entry.name)
  const dir = (name: string) => mkdir(path.join(root, name), { recursive: true })
  const write = (name: string, content = "") => writeFile(path.join(root, name), content)
  return { root, temp, origin, route, request, listing, names, dir, write, project, server }
}

test("returns one naturally sorted layer and applies the tree-only path rules", async () => {
  const { origin, route, request, listing, names, dir, write } = await fixture()
  await dir(".agent")
  await dir(".git")
  await dir("src/.cache")
  await dir("folder10")
  await dir("folder2")
  await write(".env", "test")
  await write(".DS_Store")
  await write("file10.md")
  await write("file2.md", "hi")
  expect(await names()).toEqual(["folder2", "folder10", "src", "file2.md", "file10.md"])
  expect(await names("src")).toEqual([])
  expect((await listing()).entries[3]).toMatchObject({ name: "file2.md", size: 2, kind: "file", previewable: true })
  for (const hidden of [".agent", "src/.cache", ".git", "file2.md", "missing"]) expect((await request(hidden)).status).toBe(404)
  for (const invalid of ["../", "src/../folder2", "/src", "C:\\src", "\0", "..\\folder2"]) expect((await request(invalid)).status).toBe(400)
  expect((await fetch(route + "?path=%2e%2e%2f")).status).toBe(400)
  expect((await fetch(origin + "/api/projects/missing/tree")).status).toBe(404)
  const post = await fetch(route, { method: "POST", headers: { origin } })
  expect(post.status).toBe(405)
  expect(post.headers.get("allow")).toBe("GET, HEAD")
  const head = await fetch(route, { method: "HEAD" })
  expect(head.status).toBe(200)
  expect(head.headers.get("cache-control")).toBe("no-store")
  expect(head.headers.get("x-content-type-options")).toBe("nosniff")
  expect(await head.text()).toBe("")
  expect(await (await fetch(route.replace(/\/tree$/, "/preview/.env"))).text()).toBe("test")
})

test.skipIf(process.platform === "win32")("lists valid internal symlinks and skips outside, hidden and dangling targets", async () => {
  const { root, temp, request, names, dir } = await fixture()
  await dir("src")
  await dir(".agent")
  await symlink(temp, path.join(root, "outside"))
  await symlink(path.join(root, ".agent"), path.join(root, "hidden"))
  await symlink(path.join(root, "missing"), path.join(root, "dangling"))
  await symlink(path.join(root, "src"), path.join(root, "alias"))
  expect(await names()).toEqual(["alias", "src"])
  expect(await names("alias")).toEqual([])
  for (const denied of ["outside", "hidden", "dangling"]) expect((await request(denied)).status).toBe(404)
})

test.skipIf(!hasCommand("git"))("uses the Git index, nested rules and nested repositories", async () => {
  const { root, names, request, dir, write } = await fixture()
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args])
  await dir("nested")
  const nested = path.join(root, "nested")
  git(nested, "init", "-q")
  await write("nested/tracked.log")
  git(nested, "add", "tracked.log")
  await write("nested/.gitignore", "node_modules/\ndist/\n*.log\n")
  await dir("nested/node_modules")
  await dir("nested/dist")
  await dir("nested/src")
  await write("nested/temp.log")
  await write("nested/src/.gitignore", "generated*\n!generated-keep.txt\n")
  await write("nested/src/generated.txt")
  await write("nested/src/generated-keep.txt")
  await write("nested/src/ok.md")
  await write("nested/.git/info/exclude", "local-only.txt\n")
  await write("nested/local-only.txt")
  expect(await names()).toEqual(["nested"])
  if (process.platform !== "win32") {
    await symlink("src", path.join(nested, "alias"))
    expect(await names("nested")).toEqual(["alias", "src", "tracked.log"])
    expect(await names("nested/alias")).toEqual(["generated-keep.txt", "ok.md"])
  } else {
    expect(await names("nested")).toEqual(["src", "tracked.log"])
  }
  expect(await names("nested/src")).toEqual(["generated-keep.txt", "ok.md"])
  for (const denied of ["nested/node_modules", "nested/dist"]) expect((await request(denied)).status).toBe(404)
})

test("falls back outside Git and when Git cannot be found", async () => {
  const { temp, request, names, dir, write } = await fixture()
  await dir("node_modules/package")
  await dir("dist")
  await dir("src")
  await write(".gitignore", "node_modules/\ndist/\n*.log\n")
  await write("src/.gitignore", "!keep.log\n/private.txt\n")
  await write("src/keep.log")
  await write("src/trash.log")
  await write("src/private.txt")
  await write("temp.log")
  const check = async () => {
    expect(await names()).toEqual(["src"])
    expect(await names("src")).toEqual(["keep.log"])
    expect((await request("node_modules/package")).status).toBe(404)
  }
  await check()
  const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === "PATH") ?? "PATH"
  const previous = process.env[pathKey]
  try {
    process.env[pathKey] = temp
    expect(hasCommand("git")).toBe(false)
    await check()
  } finally {
    if (previous === undefined) delete process.env[pathKey]
    else process.env[pathKey] = previous
  }
})

test("caps directory metadata at 2000 visible entries", async () => {
  const { write, listing } = await fixture()
  for (let index = 0; index <= 2000; index += 100) {
    await Promise.all(Array.from({ length: Math.min(100, 2001 - index) }, (_, offset) => write(`file${index + offset}.txt`)))
  }
  const result = await listing()
  expect(result.truncated).toBe(true)
  expect(result.entries).toHaveLength(2000)
  expect(result.entries.at(-1)?.name).toBe("file1999.txt")
})

test("a signed Connect adapter request lists only the shared workspace", async () => {
  const gatewayKeys = newDeviceKeys()
  const hostId = randomId()
  const gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname.endsWith("/challenge")) return Response.json({ challenge: "fixture-challenge" })
    if (url.pathname === "/health") return Response.json({ ok: true })
    const command = await req.json()
    if (command.action === "connect") return Response.json({
      token: "fixture-token", generation: 1, epoch: 1, gatewayPublicKey: gatewayKeys.publicKey,
      hostOrigin: url.origin, protocol: 1, tunnel: { hostname: "localhost", port: Number(url.port), protocol: "websocket" },
    })
    return Response.json({ state: "online", leases: [] })
  } })
  cleanups.push(() => gateway.stop(true))
  let configPath = ""
  const { temp, project, server, dir, write } = await fixture(async (temp, dataDir) => {
    const source = path.join(temp, "transport.ts")
    const binary = path.join(temp, process.platform === "win32" ? "transport.exe" : "transport")
    configPath = path.join(dataDir, "connect", "frpc.json")
    await writeFile(source, "setInterval(() => {}, 1000)")
    const compiler = Bun.spawn([process.execPath, "build", "--compile", source, "--outfile", binary], { stdout: "ignore", stderr: "pipe" })
    const output = await new Response(compiler.stderr).text()
    expect(await compiler.exited, output).toBe(0)
    const origin = `http://localhost:${gateway.port}`
    const directory = path.join(dataDir, "connect")
    await mkdir(directory, { recursive: true })
    await writeFile(path.join(directory, "device.json"), JSON.stringify({
      version: 1, origin, name: "Fixture", keys: newDeviceKeys(), paused: false, pendingUnbind: false,
      binding: { hostId, name: "Fixture", email: "fixture@example.com", epoch: 1, gatewayPublicKey: gatewayKeys.publicKey, url: origin },
    }))
    return { origin, frpcPath: binary }
  })
  await dir(".agent")
  await dir("node_modules")
  await write(".gitignore", "node_modules/\n")
  await write("example.md")
  const originalBytes = Buffer.from([0, 255, 42])
  await writeFile(path.join(temp, "workspace", "report.pdf"), originalBytes)
  const privateRoot = path.join(temp, "private-workspace")
  await mkdir(privateRoot)
  const other = await server.store.openProject(privateRoot, "Private workspace")
  const deadline = Date.now() + 5000
  let adapterPort: number | undefined
  while (!adapterPort && Date.now() < deadline) {
    try { adapterPort = JSON.parse(await readFile(configPath, "utf8")).proxies[0].localPort }
    catch { await Bun.sleep(50) }
  }
  expect(adapterPort, "Connect adapter did not start").toBeGreaterThan(0)
  const adapter = `http://127.0.0.1:${adapterPort}`
  const request = (url: string, signed = true) => {
    const issuedAt = Date.now()
    const lease: AccessLease = { v: 1, id: randomId(), hostId, sessionId: "session", parentId: "parent", ownerId: "owner",
      actorId: "guest", workspaceId: project.id, epoch: 1, generation: 1, method: "GET", path: url, issuedAt, expiresAt: issuedAt + 10000 }
    return fetch(adapter + url, { headers: signed ? { "x-stillon-connect-lease": signLease(lease, gatewayKeys.privateKey) } : {} })
  }
  const route = `/api/projects/${project.id}/tree`
  expect((await request(route, false)).status).toBe(403)
  const response = await request(route)
  expect(response.status).toBe(200)
  expect((await response.json() as ProjectTreeResponse).entries.map(entry => entry.name)).toEqual(["example.md", "report.pdf"])
  const chat = await server.store.createChat(project.id)
  await server.store.appendMessage(chat.id, { _id: "delivery", createdAt: Date.now(), kind: "assistant_text", finalAnswer: true, text: "[Report](report.pdf)" })
  const outputs = await request(`/api/projects/${project.id}/artifacts`)
  expect(outputs.status).toBe(200)
  expect((await outputs.json()).items.map((item: { name: string }) => item.name)).toEqual(["report.pdf"])
  expect((await request(`/api/projects/${other.id}/artifacts`)).status).toBe(403)
  const download = await request(`/api/projects/${project.id}/files/report.pdf/content?download=1`)
  expect(download.status).toBe(200)
  expect(download.headers.get("content-disposition")).toContain("report.pdf")
  expect(Buffer.from(await download.arrayBuffer())).toEqual(originalBytes)
  for (const path of [".agent", "node_modules"]) expect((await request(`${route}?path=${path}`)).status).toBe(404)
  expect((await request(`/api/projects/${other.id}/tree`)).status).toBe(403)
}, 15_000)
