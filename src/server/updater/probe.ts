import { mkdir, realpath } from "node:fs/promises"
import path from "node:path"
import { assertPlainDirectory, atomicJson, json } from "./files"
import type { UpdateControl, UpdateDeployment, UpdateState } from "./model"

/** Start the CLI with a fresh home before Bun, the shell or any server module
 * can resolve settings. Never inherit profile overrides or provider credentials. */
export function probeEnvironment(home: string, source = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value && /^(?:PATH|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|WINDIR|PATHEXT|PROGRAMFILES(?:\(X86\))?|LANG|LC_\w+|TZ|SHELL|TERM|TMPDIR|TMP|TEMP)$/i.test(key)) env[key] = value
  }
  return { ...env, HOME: home, USERPROFILE: home,
    LOCALAPPDATA: path.join(home, "AppData", "Local"), APPDATA: path.join(home, "AppData", "Roaming"),
    STILLON_RUNTIME_PROFILE: "prod", STILLON_UPDATE_PROBE: "1" }
}

export async function createProbe(deployment: UpdateDeployment, runtime: string, root: string, port: number) {
  const home = path.join(root, "home")
  await mkdir(home, { recursive: true, mode: 0o700 })
  const probe: UpdateDeployment = { ...deployment, root, dataRoot: path.join(home, ".stillon"), port,
    launch: { ...deployment.launch, homeDirectory: home, localAppDataDirectory: path.join(home, "AppData", "Local"),
      workingDirectory: runtime, environmentFile: undefined, windowsWatchdogId: undefined,
      args: [path.join(runtime, "bin", "stillon"), "--no-open", "--strict-port", "--host", "127.0.0.1", "--port", String(port)] } }
  await atomicJson(path.join(root, "deployment.json"), probe)
  return probe
}

/** Use the registered controller and its real port, but never pass the real
 * deployment file or its environment to an unaccepted candidate. */
export async function activationProbe(deployment: UpdateDeployment, control: UpdateControl, instance: string) {
  const id = control.validationId
  const state = await json<UpdateState>(path.join(deployment.root, "state.json"))
  if (!id || !/^[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9-]{36}$/.test(instance) ||
      state.id !== id || state.newRuntime !== control.runtime || !state.reuseProfile ||
      !state.isolatedActivation || state.profileAccepted || !["starting", "verifying"].includes(state.phase) ||
      deployment.launch.environmentFile) throw Error("The isolated startup request has expired.")
  const base = path.join(deployment.root, "transactions", id, "probe")
  await assertPlainDirectory(base)
  const expected = path.join(await realpath(deployment.root), "transactions", id, "probe")
  if (path.relative(expected, await realpath(base))) throw Error("Linked startup directories cannot be used.")
  const root = path.join(base, "activation-" + instance)
  await mkdir(root, { mode: 0o700 })
  return createProbe(deployment, control.runtime, root, deployment.port)
}
