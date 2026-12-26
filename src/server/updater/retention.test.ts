import { afterEach, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { copyFile, mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { BUNDLE_FILE, bundleFiles } from "../distribution/bundle"
import { atomicJson, exists } from "./files"
import { retireSupersededPackages } from "./retention"
import type { UpdateState } from "./model"

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "stillon-retention-"))
  roots.push(root)
  const oldest = path.join(root, "releases", "desktop-build-" + randomUUID())
  const previous = path.join(root, "releases", randomUUID(), "v1.0.1")
  const active = path.join(root, "releases", randomUUID(), "v1.0.2")
  const controller = path.join(root, "controllers", randomUUID())
  for (const file of [
    "bin/stillon",
    "src/server/cli.ts",
    "dist/client/index.html",
    "dist/export-viewer/index.html",
    "runtime/controller.js",
    "runtime/bun.exe",
  ]) {
    await mkdir(path.dirname(path.join(oldest, file)), { recursive: true })
    await writeFile(path.join(oldest, file), file)
  }
  await atomicJson(path.join(oldest, "package.json"), { version: "1.0.0" })
  const target = { platform: "win32", architecture: "x64" }
  await atomicJson(path.join(oldest, BUNDLE_FILE), {
    schema: 1,
    version: "1.0.0",
    buildId: "build",
    revision: "a".repeat(40),
    ...target,
    bunVersion: Bun.version,
    minimumUpdaterProtocol: 1,
    files: await bundleFiles(oldest),
  })
  await mkdir(controller, { recursive: true })
  for (const file of ["bun.exe", "controller.js"])
    await copyFile(path.join(oldest, "runtime", file), path.join(controller, file))
  for (const dir of [previous, active]) await mkdir(dir, { recursive: true })
  const row = (oldRuntime: string, newRuntime: string): UpdateState => ({
    id: randomUUID(),
    phase: "succeeded",
    oldRuntime,
    newRuntime,
    updatedAt: new Date().toISOString(),
    targetTag: "v1.0.2",
    prepareOnly: false,
  })
  const state = row(previous, active)
  const prior = row(oldest, previous)
  const tx = path.join(root, "transactions", prior.id)
  const probe = path.join(tx, "probe")
  await atomicJson(path.join(probe, "deployment.json"), { root: probe, dataRoot: path.join(probe, "home", ".stillon") })
  await atomicJson(path.join(tx, "desktop-transition.json"), {
    ...prior,
    oldDeployment: { controller: path.join(controller, "controller.js") },
  })
  await atomicJson(path.join(tx, "journal.json"), prior)
  await atomicJson(path.join(root, "transactions", state.id, "journal.json"), state)
  await atomicJson(path.join(root, "state.json"), state)
  await atomicJson(path.join(root, "control.json"), { runtime: active, paused: false })
  const deployment = {
    root,
    ...target,
    controller: path.join(root, "controllers", "current", "controller.js"),
    dataRoot: path.join(root, "profile"),
    launch: { executable: path.join(root, "controllers", "current", "bun.exe"), workingDirectory: active },
  }
  await atomicJson(path.join(root, "deployment.json"), deployment)
  return {
    root,
    active,
    previous,
    oldest,
    state,
    prior,
    controller,
    probe,
    tx,
    deployment,
    run: () => retireSupersededPackages(root, state),
  }
}

test("successful switches retire unreferenced verified packages and probes", async () => {
  const f = await fixture()
  await f.run()
  await f.run()
  for (const file of [f.oldest, f.controller, f.probe]) expect(await exists(file)).toBe(false)
})

test("unverified recovery data pins its runtime and controller", async () => {
  const f = await fixture()
  const keep = ["data", "after-failed-update", "recovery-prestart-test"].map((name) =>
    path.join(f.tx, name, "file.json"),
  )
  for (const file of keep) await atomicJson(file, {})
  await f.run()
  await f.run()
  expect(await exists(f.probe)).toBe(false)
  for (const file of [f.active, f.previous, f.oldest, f.controller, ...keep]) expect(await exists(file)).toBe(true)
})

test("failed, pending recovery and mismatched active state prevent retirement", async () => {
  const f = await fixture()
  for (const phase of ["failed", "recovery-required", "rolled-back", "prepared"] as const)
    await retireSupersededPackages(f.root, { ...f.state, phase })
  expect(await exists(f.probe)).toBe(true)
  const journal = path.join(f.root, "transactions", randomUUID(), "journal.json")
  await atomicJson(journal, { id: path.basename(path.dirname(journal)), phase: "recovery-required" })
  await f.run()
  expect(await exists(f.oldest)).toBe(true)
  await rm(journal)
  await atomicJson(path.join(f.root, "control.json"), { runtime: f.oldest, paused: false })
  await f.run()
  expect(await exists(f.oldest)).toBe(true)
})

test("pins launcher and prepared runtimes and preserves edited packages", async () => {
  const f = await fixture()
  for (const name of ["desktop.json", "prepared-package.json"]) {
    const file = path.join(f.root, name)
    await atomicJson(file, { runtime: f.oldest })
    await f.run()
    expect(await exists(f.oldest)).toBe(true)
    await rm(file)
  }
  await writeFile(path.join(f.oldest, "notes.txt"), "user")
  await f.run()
  expect(await exists(f.oldest)).toBe(true)
})

test("linked release parents cannot redirect deletion", async () => {
  const f = await fixture()
  const releases = path.join(f.root, "releases")
  const saved = path.join(f.root, "saved")
  await rename(releases, saved)
  await symlink(saved, releases, process.platform === "win32" ? "junction" : "dir")
  await f.run()
  expect(await exists(f.oldest)).toBe(true)
})

test("an active controller survives retirement of an unreferenced release", async () => {
  const f = await fixture()
  await atomicJson(path.join(f.root, "deployment.json"), {
    ...f.deployment,
    controller: path.join(f.controller, "controller.js"),
  })
  await f.run()
  expect(await exists(f.controller)).toBe(true)
  expect(await exists(f.oldest)).toBe(false)
})

test("a stale success cannot override a recovery state with the same id", async () => {
  const f = await fixture()
  await atomicJson(path.join(f.root, "state.json"), { ...f.state, phase: "recovery-required" })
  await f.run()
  expect(await exists(f.probe)).toBe(true)
  expect(await exists(f.oldest)).toBe(true)
})

test("downloaded version paths follow the same retention rule", async () => {
  const f = await fixture()
  const runtime = path.join(f.root, "releases", randomUUID(), "v1.0.0")
  await mkdir(path.dirname(runtime))
  await rename(f.oldest, runtime)
  await rm(path.join(f.tx, "desktop-transition.json"))
  await atomicJson(path.join(f.tx, "journal.json"), { ...f.prior, oldRuntime: runtime })
  await f.run()
  expect(await exists(runtime)).toBe(false)
  expect(await exists(f.previous)).toBe(true)
})

test("a pending prepared install permits manual review but pins both the live and previous versions", async () => {
  const f = await fixture()
  const pending = { ...f.state, id: randomUUID(), phase: "prepared" as const, prepareOnly: true,
    oldRuntime: f.active, newRuntime: path.join(f.root, "releases", randomUUID(), "v1.0.3") }
  await atomicJson(path.join(f.root,"state.json"),pending)
  const { collect } = await import("./retention")
  const mode = {action:"packages" as const, items:[], selected:new Set<string>(), completed:false}
  await collect(f.root,pending,mode)
  expect(mode.completed).toBe(true)
  expect(await exists(f.previous)).toBe(true)
  expect(await exists(f.oldest)).toBe(false)
})

test("an inconsistent runner prevents manual and automatic cleanup", async () => {
  const f = await fixture()
  await atomicJson(path.join(f.root,"runner.json"),{runtime:f.previous})
  await f.run()
  expect(await exists(f.oldest)).toBe(true)
  expect(await exists(f.probe)).toBe(true)
})

test("unpublished legacy drafts pin their programs but no longer block unrelated cleanup",async()=>{
  const f=await fixture()
  const id=randomUUID()
  const staged=path.join(f.root,"releases","desktop-build-"+id)
  await mkdir(staged)
  const row={id,phase:"queued",oldRuntime:f.oldest,newRuntime:staged,oldDeployment:f.deployment,newDeployment:f.deployment}
  await atomicJson(path.join(f.root,"transactions",id,"desktop-transition.json"),row)
  await f.run()
  expect(await exists(f.probe)).toBe(false)
  expect(await exists(f.oldest)).toBe(true)
  expect(await exists(staged)).toBe(true)
})

test("automatic cleanup yields its lease to a foreground installer and resumes on a later pass", async () => {
  const f = await fixture()
  const lock = f.root + ".desktop-lock"
  await mkdir(lock)
  try {
    await f.run()
    for (const file of [f.oldest, f.controller, f.probe]) expect(await exists(file)).toBe(true)
  } finally { await rm(lock, { recursive: true }) }
  await f.run()
  for (const file of [f.oldest, f.controller, f.probe]) expect(await exists(file)).toBe(false)
})
