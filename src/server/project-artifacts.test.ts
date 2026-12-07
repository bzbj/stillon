import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ProjectArtifactsResponse } from "../shared/project-artifacts"
import { hasCommand } from "./process-utils"
import { scanProjectArtifacts } from "./project-artifacts"
import { startStillOnServer } from "./server"

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture() {
  const temp = await mkdtemp(path.join(tmpdir(), "stillon-artifacts-"))
  cleanups.push(() => rm(temp, { recursive: true, force: true }))
  const root = path.join(temp, "workspace")
  await mkdir(root)
  const put = async (name: string, time = 10) => {
    const file = path.join(root, name)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, "example")
    await utimes(file, time, time)
  }
  const git = (directory: string, ...args: string[]) => execFileSync("git", ["-C", path.join(root, directory), ...args])
  const scan = () => scanProjectArtifacts(root, new AbortController().signal)
  return { root, temp, put, git, scan }
}

async function populate(put: Awaited<ReturnType<typeof fixture>>["put"]) {
  for (const file of ["output/report/index.html", "docs/合同.docx", "notes.md", "build.config.html",
    ".agent/report.html", "dist/index.html", "node_modules/x/index.html"]) await put(file)
  await put("REPORT.PDF", 30)
  await put("docs/合同.docx", 20)
}

for (const git of [false, true]) {
  test.skipIf(git && !hasCommand("git"))(`scans and sorts outputs with ${git ? "Git" : "fallback ignore rules"}`, async () => {
    const { root, temp, put, git: runGit, scan } = await fixture()
    if (git) {
      runGit("", "init", "-q")
      await put("tracked.pdf", 5)
      runGit("", "add", "tracked.pdf")
    }
    await populate(put)
    await writeFile(path.join(root, ".gitignore"), "dist/\nnode_modules/\ntracked.pdf\n")
    if (process.platform !== "win32") {
      const outside = path.join(temp, "outside.pdf")
      await writeFile(outside, "outside")
      await symlink(outside, path.join(root, "outside.pdf"))
    }
    const result = await scan()
    expect(result.partial).toBe(false)
    expect(result.items.map(item => item.path)).toEqual([
      "REPORT.PDF", "docs/合同.docx", "output/report/index.html", ...(git ? ["tracked.pdf"] : []),
    ])
    expect(result.items.at(2)).toMatchObject({ kind: "web", size: 7, previewable: true })
  })
}

test.skipIf(!hasCommand("git"))("discovers repositories beneath Git and non-Git workspaces", async () => {
  const { root, put, git, scan } = await fixture()
  await put("container/nested/tracked.pdf")
  await put("container/nested/hidden/output.html")
  await writeFile(path.join(root, "container/nested/.gitignore"), "hidden/\n*.pdf\n")
  git("container/nested", "init", "-q")
  git("container/nested", "add", "-f", "tracked.pdf")
  expect((await scan()).items.map(item => item.path)).toEqual(["container/nested/tracked.pdf"])
  git("", "init", "-q")
  await put("container/secret/nested/report.pdf")
  git("container/secret/nested", "init", "-q")
  await writeFile(path.join(root, ".git/info/exclude"), "secret/\n")
  expect((await scan()).items.map(item => item.path)).toEqual(["container/nested/tracked.pdf"])
})

test("reports partial scans and serves bounded GET and HEAD responses", async () => {
  const { root, temp, put } = await fixture()
  await put("one.pdf", 10)
  await put("two.pdf", 20)
  const partial = await scanProjectArtifacts(root, new AbortController().signal, { candidates: 1, directories: 5, timeMs: 1500 })
  expect(partial.partial).toBe(true)
  expect(partial.items).toHaveLength(1)

  const server = await startStillOnServer({ dataDir: path.join(temp, "data"), port: 0, openBrowser: false, discoveryHome: temp })
  cleanups.push(() => server.stop())
  const project = await server.store.openProject(root, "Example")
  const origin = `http://127.0.0.1:${server.port}`
  const route = `${origin}/api/projects/${project.id}/artifacts`
  const response = await fetch(route + "?limit=1")
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect((await response.json() as ProjectArtifactsResponse).items.map(item => item.name)).toEqual(["two.pdf"])
  expect((await fetch(`${origin}/api/projects/missing/artifacts`)).status).toBe(404)
  expect((await fetch(route, { method: "HEAD" })).headers.get("x-content-type-options")).toBe("nosniff")
  const post = await fetch(route, { method: "POST", headers: { Origin: origin } })
  expect(post.status).toBe(405)
  expect(post.headers.get("allow")).toBe("GET, HEAD")
})
