import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

test("bundled desktop worker with refreshed PATH reaches the journal without an entry import cycle", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-controller-entry-"))
  let child: ReturnType<typeof Bun.spawn> | undefined
  let timedOut = false
  try {
    const result = await Bun.build({ entrypoints: [path.join(import.meta.dir, "entry.ts")], outdir: root, naming: "controller.js", target: "bun", packages: "bundle" })
    expect(result.success).toBe(true)
    // A version-only release should not change the independent controller.
    const controller = await Bun.file(path.join(root, "controller.js")).text()
    expect(controller).not.toContain("APP_VERSION")
    expect(controller).not.toContain("package_default.version")
    const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("STILLON_UPDATE_") && !key.startsWith("STILLON_CONNECT_") && key !== "STILLON_RUNTIME_PROFILE"))
    child = Bun.spawn([process.execPath, "--no-env-file", path.join(root, "controller.js"), "desktop-worker", path.join(root, "missing")], {
      env: { ...environment, STILLON_REFRESH_PATH: "1", SHELL: process.platform === "win32" ? environment.SHELL : "/bin/sh" },
      stdin: "ignore", stdout: "pipe", stderr: "pipe",
    })
    const timer = setTimeout(() => { timedOut = true; child?.kill() }, 10_000)
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr as ReadableStream<Uint8Array>).text()])
    clearTimeout(timer)
    expect(timedOut).toBe(false)
    expect(code).not.toBe(0)
    expect(stderr).toContain("desktop-transition.json")
    expect(stderr).toContain("ENOENT")
  } finally {
    if (child?.exitCode === null) { child.kill(); await child.exited }
    await rm(root, { recursive: true, force: true })
  }
}, 20_000)

test("a reused controller reads the new deployment when it receives a later request", async () => {
  const { controllerUpdates } = await import("./entry")
  const { atomicJson } = await import("./files")
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-controller-reuse-"))
  try {
    const deployment = { root, controller: path.join(root, "controller.js"), controllerUpdates: true, launch: { workingDirectory: "old" } } as import("./model").UpdateDeployment
    await atomicJson(path.join(root, "deployment.json"), { ...deployment, launch: { workingDirectory: "next" } })
    await atomicJson(path.join(root, "request.json"), {})
    const executed: string[] = []
    const tick = controllerUpdates(deployment, async d => { executed.push(d.launch.workingDirectory) })
    tick()
    for (let i = 0; !executed.length && i < 100; i++) await Bun.sleep(10)
    expect(executed).toEqual(["next"])
    await atomicJson(path.join(root, "deployment.json"), { ...deployment, controller: "different" })
    tick()
    await Bun.sleep(100)
    expect(executed).toEqual(["next"])
  } finally { await rm(root, { recursive: true, force: true }) }
})
