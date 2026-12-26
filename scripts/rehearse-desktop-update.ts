import { assertAppearanceFixture, seedAppearanceFixture } from "./appearance-fixture"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"
import { BUNDLE_FILE, artifactName, bunRelativePath, sha256, verifyBundle, type RuntimeBundle } from "../src/server/distribution/bundle"
import { preparePackage } from "../src/server/distribution/updates"
import { appStatus, pauseManagedServer, waitUntil } from "../src/server/updater/control"
import { createManagedUpdateApi } from "../src/server/updater/api"
import { realUpdateEffects } from "../src/server/updater/engine"
import { worker } from "../src/server/updater/entry"
import { atomicJson, json } from "../src/server/updater/files"
import type { UpdateDeployment, UpdateState } from "../src/server/updater/model"
import { prepareRuntimeTransport } from "../src/server/connect/transport"
import { WEB_UI_CONFIG, readWebUIChannel } from "../src/server/distribution/web-ui-package"

/** Real packaged app/controller, synthetic next release, disposable user data. */
export async function rehearseDesktopUpdate(runtime: string, root: string, env: NodeJS.ProcessEnv) {
  const previous = await verifyBundle(runtime)
  // A Beta must discover the final release of its own version.
  const [base, beta] = previous.version.split("-beta.")
  const parts = base.split(".").map(Number)
  if (!beta) parts[parts.length - 1]++
  const version = parts.join(".")
  const candidate: RuntimeBundle = { ...previous, version, buildId: `${previous.buildId}-rehearsal`, files: { ...previous.files } }
  const files: Record<string, Uint8Array> = Object.create(null)
  for (const name of Object.keys(previous.files)) files[name] = await Bun.file(path.join(runtime, name)).bytes()
  const pkg = JSON.parse(new TextDecoder().decode(files["package.json"]))
  pkg.version = version
  files["package.json"] = new TextEncoder().encode(JSON.stringify(pkg, null, 2) + "\n")
  files["dist/client/index.html"] = new TextEncoder().encode(new TextDecoder().decode(files["dist/client/index.html"]) + `\n<!-- update rehearsal ${version} -->\n`)
  const changed = ["package.json", "dist/client/index.html"]
  const webUI = await readWebUIChannel(runtime, previous)
  if (webUI) {
    files[WEB_UI_CONFIG] = new TextEncoder().encode(JSON.stringify({ ...webUI, target: version + "-" + candidate.revision }) + "\n")
    changed.push(WEB_UI_CONFIG)
  }
  for (const [suffix, compress] of [[".gz", gzipSync], [".br", brotliCompressSync]] as const) {
    const name = `dist/client/index.html${suffix}`
    if (files[name]) { files[name] = compress(files["dist/client/index.html"]); changed.push(name) }
  }
  for (const name of changed) candidate.files[name] = { ...candidate.files[name], sha256: sha256(files[name]), size: files[name].byteLength }
  files[BUNDLE_FILE] = new TextEncoder().encode(JSON.stringify(candidate))
  const bytes = await new Bun.Archive(files, { compress: "gzip" }).bytes()
  const artifact = { platform: candidate.platform, architecture: candidate.architecture, name: artifactName(version, candidate.platform, candidate.architecture),
    buildId: candidate.buildId, sha256: sha256(bytes), size: bytes.byteLength }
  const metadata = new TextEncoder().encode(JSON.stringify({ schema: 1, tag: `v${version}`, artifacts: [artifact] }))
  let downloads = 0
  const downloader = async (url: string) => { downloads++; return url.endsWith(".json") ? metadata : bytes }
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) })
  const port = reservation.port!; await reservation.stop(true)
  const home = path.join(root, "home")
  const deployment: UpdateDeployment = { schema: 1, platform: previous.platform, architecture: previous.architecture,
    root, port, controller: path.join(runtime, "runtime/controller.js"), dataRoot: path.join(home, ".stillon"),
    launch: { executable: path.join(runtime, bunRelativePath(previous.platform)),
      args: [path.join(runtime, "bin/stillon"), "--no-open", "--strict-port", "--port", String(port)],
      workingDirectory: runtime, homeDirectory: home, pathEnvironment: env.PATH ?? "", localAppDataDirectory: path.join(home, "AppData/Local") } }
  const skin = path.join(deployment.dataRoot, "customizations/skins/personal/custom.css")
  await mkdir(path.dirname(skin), { recursive: true }); await writeFile(skin, "user-owned-skin")
  const personalAppearance = await seedAppearanceFixture(deployment.dataRoot)
  await atomicJson(path.join(root, "deployment.json"), deployment)
  await atomicJson(path.join(root, "control.json"), { runtime, paused: false })
  await prepareRuntimeTransport(runtime, { homeDirectory: home, localAppDataDirectory: deployment.launch.localAppDataDirectory })
  const startController = () => Bun.spawn([deployment.launch.executable, "--no-env-file", deployment.controller, "serve", root], {
    cwd: runtime, env: { ...env, HOME: home, USERPROFILE: home, LOCALAPPDATA: deployment.launch.localAppDataDirectory },
    stdin: "ignore", stdout: Bun.file(path.join(root, "controller.out.log")), stderr: Bun.file(path.join(root, "controller.err.log")),
  })
  let controller = startController()
  try {
    await waitUntil(async () => (await appStatus(deployment))?.version === previous.version)
    const effects = realUpdateEffects(deployment)
    effects.prepare = (state) => preparePackage(deployment, state, { download: downloader, probe: realProbe })
    const verify = effects.verify
    let fail = true
    effects.verify = async (selected) => {
      await verify(selected)
      if (fail && selected !== runtime) {
        await writeFile(skin, "failed-version-migration")
        for (const file of [personalAppearance.settingsPath, personalAppearance.assetPath, personalAppearance.skinPath]) await writeFile(file, "failed-version-appearance")
        throw new Error("Intentional candidate health failure")
      }
    }
    // Exercise the same durable consent path without opening a browser or
    // touching the signed-in user's service registration.
    let wakes = 0
    const api = createManagedUpdateApi(runtime, root, async () => { wakes++ }, async () => `v${version}`)
    const automatic = await api.read(true)
    if (!automatic.prepareOnly || !automatic.autoDownload) throw new Error("Discovery must only prepare")
    await worker(deployment, { update: effects })
    await worker(deployment, { update: effects })
    if ((await api.read(true)).phase !== "prepared" || (await appStatus(deployment))?.version !== previous.version) {
      throw new Error("Prepared update must wait for explicit approval")
    }
    await api.request(`v${version}`, false)
    const queued = await api.read()
    if (wakes !== 2 || queued.phase !== "queued" || queued.prepareOnly) throw new Error("Expected one durable update request")
    const idle = effects.idle!
    let simulatedBusy = true
    effects.idle = async () => {
      if (simulatedBusy) { simulatedBusy = false; return false }
      return idle()
    }
    await worker(deployment, { update: effects })
    const rolledBack = await json<UpdateState>(path.join(root, "state.json"))
    if (rolledBack.phase !== "rolled-back" || await readFile(skin, "utf8") !== "user-owned-skin") throw new Error(`Packaged rollback did not restore the original skin (${rolledBack.phase}: ${rolledBack.error ?? "no transaction error"})`)
    const quarantine = path.join(home, `.stillon-after-failed-${rolledBack.id}`, "customizations/skins/personal/custom.css")
    if (await readFile(quarantine, "utf8") !== "failed-version-migration") throw new Error("Failed-version customizations were not quarantined")
    await assertAppearanceFixture(deployment.dataRoot)
    fail = false
    if (simulatedBusy) throw new Error("Deferred install skipped the idle check")
    await api.setAutoDownload!(false)
    await api.request(`v${version}`, true)
    await worker(deployment, { update: effects })
    if ((await api.read()).phase !== "prepared") throw new Error("Manual preparation failed")
    // Boot the current controller with the prepared cache. Only a new
    // approval may trigger the switch, with no OS task or test-side worker.
    await pauseManagedServer(deployment)
    controller.kill()
    await controller.exited
    deployment.controllerUpdates = true
    await atomicJson(path.join(root, "deployment.json"), deployment)
    await atomicJson(path.join(root, "control.json"), { runtime, paused: false })
    controller = startController()
    await waitUntil(async () => (await appStatus(deployment))?.version === previous.version)
    const currentApi = createManagedUpdateApi(runtime, root, undefined, async () => `v${version}`)
    if ((await currentApi.read()).phase !== "prepared") throw new Error("Restart lost staged update")
    await currentApi.request(`v${version}`, false)
    await waitUntil(async () => ["succeeded", "failed", "rolled-back"].includes((await json<UpdateState>(path.join(root, "state.json"))).phase))
    const success = await json<UpdateState>(path.join(root, "state.json"))
    if (success.phase !== "succeeded" || (await appStatus(deployment))?.version !== version || await readFile(skin, "utf8") !== "user-owned-skin") throw new Error(`Packaged upgrade did not preserve the personal skin (${success.phase}: ${success.error ?? "no transaction error"})`)
    await assertAppearanceFixture(deployment.dataRoot)
    if (downloads !== 2) throw new Error("The prepared candidate was downloaded again instead of reused")
    return { status: "passed", oldVersion: previous.version, fixtureVersion: version, downloads,
      checks: ["automatic and manual preparation wait for separate confirmation", "web approval handled by the existing controller", "deferred install after simulated busy check", "real bundled controller and application", "download/unpack/probe/switch", "failed-version skin quarantined and rollback restored", "prepared package reused", "successful upgrade preserved personal skin", "appearance settings and portable background survived update/rollback"] }
  } finally {
    await pauseManagedServer(deployment).catch(() => {})
    controller.kill(); await controller.exited
  }
}

import { probeRuntime as realProbe } from "../src/server/updater/engine"
