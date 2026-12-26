import { lstat, realpath } from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import { agentDirectory, agentExecutable } from "../service/macos-agent"
import { assertPlainDirectory } from "../updater/files"
import type { UpdateDeployment } from "../updater/model"
import { bundleFiles, bunRelativePath, sha256, type RuntimeBundle } from "./bundle"

export async function verifyControllerFiles(deployment: UpdateDeployment, bundle: RuntimeBundle) {
  const base = path.join(deployment.root, "controllers")
  const directory = path.dirname(deployment.controller)
  await assertPlainDirectory(base)
  await assertPlainDirectory(directory)
  if (path.dirname(directory) !== base || path.relative(await realpath(base), await realpath(directory)) !== path.basename(directory))
    throw new Error("The update controller is outside this installation.")
  for (const [file, name] of [[deployment.controller, "runtime/controller.js"],
    [deployment.launch.executable, bunRelativePath(deployment.platform)]]) {
    const stat = await lstat(file)
    if (!stat.isFile() || file !== path.join(directory, path.basename(name)) ||
        stat.size !== bundle.files[name].size || sha256(await Bun.file(file).bytes()) !== bundle.files[name].sha256)
      throw Error("The update controller has changed. The previous installation was preserved.")
  }
}

export async function reusableController(deployment: UpdateDeployment, active: RuntimeBundle, next: RuntimeBundle) {
  if (!deployment.controllerUpdates || deployment.macosDailyUpdater || deployment.launch.environmentFile ||
      deployment.platform !== next.platform || deployment.architecture !== next.architecture) return false
  for (const name of ["runtime/controller.js", bunRelativePath(deployment.platform)]) {
    if (active.files[name]?.sha256 !== next.files[name]?.sha256) return false
  }
  await verifyControllerFiles(deployment, next)
  if (deployment.platform === "win32") return !!deployment.launch.windowsWatchdogId && !deployment.launch.responsibleExecutable
  const home = deployment.launch.homeDirectory
  if (deployment.launch.responsibleExecutable !== agentExecutable(home)) return false
  const prefix = "macos/StillOn Agent.app/"
  const helper = Object.fromEntries(Object.entries(next.files).filter(([name]) => name.startsWith(prefix))
    .map(([name, file]) => [name.slice(prefix.length), file]))
  if (!helper["Contents/MacOS/StillOn Agent"]?.executable || !helper["Contents/Info.plist"]) return false
  const installed = await bundleFiles(path.join(agentDirectory(home), "StillOn Agent.app"))
  return isDeepStrictEqual({ ...installed }, helper)
}
