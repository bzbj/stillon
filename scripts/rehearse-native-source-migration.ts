import { mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { assertAppearanceFixture } from "./appearance-fixture"
import { bunRelativePath, copyBundle, verifyBundle } from "../src/server/distribution/bundle"
import { resolveServiceBackend, runServiceCommand } from "../src/server/service"
import { captureServiceRegistration } from "../src/server/updater/registration"
import { appStatus, waitUntil } from "../src/server/updater/control"
import { atomicJson, json } from "../src/server/updater/files"
import { installUpdateWorker } from "../src/server/updater/native"
import { updateRoot, type UpdateDeployment } from "../src/server/updater/model"
import { createHash } from "node:crypto"
import type { DesktopTransition } from "../src/server/distribution/transition"

/** Disposable native CI only: simulate a managed source deployment, then migrate
 * through the exact bundled CLI/native helper. Never run against a user profile. */
export async function rehearseNativeSourceMigration(runtime: string, profile: string, env: NodeJS.ProcessEnv,
  run: (command: string[], env: NodeJS.ProcessEnv) => Promise<string>) {
  if (process.env.CI !== "true") throw new Error("Native source migration acceptance requires a disposable CI runner")
  const bundle = await verifyBundle(runtime)
  const root = updateRoot(bundle.platform, profile, env.LOCALAPPDATA)
  const previous = bundle.version === "0.8.10.3"
  const source = previous ? path.join(root, "releases", "preview2") : path.join(path.dirname(profile), "legacy managed source")
  await copyBundle(runtime, source, bundle)
  if (previous) {
    const pkg = path.join(source, "package.json")
    const bytes = Buffer.from(JSON.stringify({ ...await Bun.file(pkg).json(), version: "0.8.10.2" }))
    await writeFile(pkg, bytes)
    await atomicJson(path.join(source, "stillon-bundle.json"), { ...bundle, version: "0.8.10.2",
      files: { ...bundle.files, "package.json": { ...bundle.files["package.json"], size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } } })
    await atomicJson(path.join(root, "desktop.json"), { schema: 1, runtime: source, phase: "installed" })
  } else await unlink(path.join(source, "stillon-bundle.json"))
  const environmentFile = path.join(profile, "private-service.env")
  await writeFile(environmentFile, "MIGRATION_NATIVE_FIXTURE=preserved\n")
  const deployment: UpdateDeployment = { schema: 1, platform: bundle.platform, architecture: bundle.architecture,
    root, port: 3210, controller: path.join(source, "runtime/controller.js"), dataRoot: path.join(profile, ".stillon"),
    launch: { executable: path.join(source, bunRelativePath(bundle.platform)), workingDirectory: source,
      homeDirectory: profile, localAppDataDirectory: env.LOCALAPPDATA, pathEnvironment: env.PATH ?? "", environmentFile,
      args: [path.join(source, "bin/stillon"), "--no-open", "--strict-port", "--host", "127.0.0.1", "--port", "3210"] } }
  const history = path.join(deployment.dataRoot, "migration-history-fixture.json")
  await mkdir(deployment.dataRoot, { recursive: true })
  await writeFile(history, "native source history retained")
  await atomicJson(path.join(root, "deployment.json"), deployment)
  await atomicJson(path.join(root, "control.json"), { runtime: source, paused: false })
  const launch = { ...deployment.launch, args: [deployment.controller, "serve", root], workingDirectory: root, environmentFile: undefined }
  const daily = previous && bundle.platform === "darwin"
  const custom = daily ? { ...launch, macosProxy: { http_proxy: "http://localhost:1234", NO_PROXY: "*", no_proxy: "*" } } : launch
  await resolveServiceBackend(bundle.platform).install({ launch: custom, run: runServiceCommand, log: console.log, warn: console.warn })
  const registration = await captureServiceRegistration(bundle.platform, launch)
  await atomicJson(path.join(root, "setup.json"), { phase: "enabled", registration, updatedAt: new Date().toISOString() })
  await installUpdateWorker(daily ? { ...deployment, macosDailyUpdater: true } : deployment)
  await waitUntil(async () => (await appStatus(deployment))?.version === (previous ? "0.8.10.2" : bundle.version))
  await run([path.join(runtime, bunRelativePath(bundle.platform)), "--no-env-file", path.join(runtime, "bin/desktop"), "--no-open", previous ? "--update" : "--migrate"], env)
  const result = await json<DesktopTransition>(path.join(root, "desktop-transition.json"))
  if (result.phase !== "succeeded") throw new Error("Native source migration did not succeed: " + result.error)
  if (await readFile(history, "utf8") !== "native source history retained") throw new Error("Native source history changed during migration")
  if (await readFile(environmentFile, "utf8") !== "MIGRATION_NATIVE_FIXTURE=preserved\n") throw new Error("Source service environment changed")
  const next = await json<UpdateDeployment>(path.join(root, "deployment.json"))
  const legacy = bundle.platform === "win32" ? path.join(root, "updater-task.xml")
    : path.join(profile, "Library/LaunchAgents/com.bzbj.stillon.updater.plist")
  if (next.controller === deployment.controller || !Buffer.from(await Bun.file(next.controller).bytes()).equals(await Bun.file(path.join(runtime, "runtime/controller.js")).bytes())) throw new Error("Controller was not replaced")
  if (daily) {
    const app = await readFile(registration.serviceFile, "utf8")
    if (!app.includes("http://localhost:1234") || !next.macosDailyUpdater || !(await readFile(legacy, "utf8")).includes("<integer>86400</integer>")) throw new Error("Lost proxy or daily schedule")
  } else if (!next.controllerUpdates || await Bun.file(legacy).exists()) throw new Error("Migration left a legacy updater")
  if (next.launch.environmentFile !== environmentFile || next.port !== 3210 || next.launch.pathEnvironment !== deployment.launch.pathEnvironment) throw new Error("Source service configuration was not retained")
  await verifyBundle(result.newRuntime, bundle)
  await assertAppearanceFixture(deployment.dataRoot)
  await run([path.join(runtime, bunRelativePath(bundle.platform)), "--no-env-file", path.join(runtime, "bin/desktop"), "--no-open"], env)
  return { status: "passed", checks: ["real native source service and updater migrated", "dedicated native recovery helper", "controller handover with bundled Bun", previous ? "simulated Preview 2 package upgrade" : "same-version channel migration without Git/install/build", "history, appearance and environment preserved", "repeat launch uses package deployment"] }
}
