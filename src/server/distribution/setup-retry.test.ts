import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createServiceLaunchSpec } from "../service"
import { getMacosServicePaths } from "../service/macos"
import { getWindowsServicePaths } from "../service/windows"
import { worker } from "../updater/entry"
import { atomicJson, json } from "../updater/files"
import type { UpdateDeployment } from "../updater/model"
import type { ServiceRegistration } from "../updater/registration"
import { runSetupTransaction, type SetupState } from "../updater/setup"
import { bunRelativePath, type RuntimeBundle } from "./bundle"
import { retryDesktopSetup } from "./setup-retry"

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function fixture(phase: SetupState["phase"], platform: "darwin" | "win32" = "darwin") {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-setup-retry-"))
  roots.push(root)
  const save = (name: string, value: unknown) => atomicJson(path.join(root, name + ".json"), value)
  const home = path.join(root, "home")
  const control = { runtime: path.join(root, "releases", "desktop"), paused: false }
  const port = 37218
  const launch = JSON.parse(JSON.stringify(createServiceLaunchSpec({ homeDirectory: home, port,
    entrypoint: path.join(control.runtime, "bin", "stillon"), executable: path.join(control.runtime, bunRelativePath(platform)),
    workingDirectory: control.runtime, host: "127.0.0.1", pathEnvironment: "" })))
  const registration: ServiceRegistration = { schema: 1, platform, launch, serviceHash: "original",
    serviceFile: platform === "darwin" ? getMacosServicePaths(home).plistPath : getWindowsServicePaths(launch).taskXml,
    ...(platform === "win32" ? { windowsCommand: "encoded", nativeHash: "original" } : {}) }
  const d: UpdateDeployment = { schema: 1, root, port, controllerUpdates: true, platform, architecture: "arm64",
    dataRoot: path.join(home, ".stillon"), controller: path.join(root, "controllers", "1", "controller.js"),
    launch: { ...launch, executable: path.join(root, "controllers", "1", "bun") } }
  await save("deployment", d)
  await save("control", control)
  await save("desktop", { schema: 1, runtime: control.runtime, phase: "staged" })
  await save("service-registration", registration)
  await save("setup", { phase, registration, updatedAt: new Date().toISOString() })
  const read = () => json<SetupState>(path.join(root, "setup.json"))
  const calls: string[] = []
  const service = { check: async () => { calls.push("check") }, install: async () => { calls.push("adopt") },
    verify: async () => { calls.push("verify") }, restore: async () => { calls.push("restore") } }
  const actions = {
    verify: async () => {}, verifyManaged: async (): Promise<never> => { throw Error("custom") },
    controller: async () => {}, start: async () => { throw Error("already running") },
    status: async () => ({ ok: true, port }), ready: async () => {},
    schedule: async () => { await runSetupTransaction(d, service) },
  }
  const retry = () => retryDesktopSetup(d, control, {} as RuntimeBundle, () => {}, actions)
  return { d, retry, save, read, registration, calls, service, actions }
}

for (const phase of ["prepared", "queued", "failed", "restored", "installing", "verifying", "restoring", "recovery-required"] as const) {
  test("verified first-time setup resumes once from " + phase, async () => {
    const f = await fixture(phase, phase === "failed" ? "win32" : "darwin")
    await f.retry()
    await f.retry()
    const restore = ["installing", "verifying", "restoring", "recovery-required"].includes(phase)
    expect(f.calls).toEqual([...(restore ? ["restore"] : []), "check", "adopt", "verify"])
    expect((await f.read()).phase).toBe("enabled")
  })
}

test("a failed restore stays parked through scheduled wakes and receives only one attempt per retry", async () => {
  const f = await fixture("recovery-required")
  f.service.restore = async () => { f.calls.push("restore"); throw Error("access denied") }
  await worker(f.d, { setup: () => f.service })
  expect(f.calls).toEqual([])
  await expect(f.retry()).rejects.toThrow("access denied")
  await worker(f.d, { setup: () => f.service })
  expect(f.calls).toEqual(["restore"])
  expect((await f.read()).phase).toBe("recovery-required")
})

test("a first-time setup retry cannot adopt custom services, changed registrations, or pending work", async () => {
  for (const condition of ["custom", "registration", "pending", "controller", "busy"] as const) {
    const f = await fixture("recovery-required")
    if (condition === "custom") f.actions.verify = async () => { throw Error("changed") }
    if (condition === "registration") await f.save("service-registration", { ...f.registration, serviceHash: "changed" })
    if (condition === "pending") await f.save("request", {})
    if (condition === "controller") f.actions.controller = async () => { throw Error("replaced") }
    if (condition === "busy") f.actions.ready = async () => { throw Error("busy") }
    await expect(f.retry()).rejects.toThrow()
    expect(f.calls).toEqual([])
    expect((await f.read()).phase).toBe("recovery-required")
  }
})
