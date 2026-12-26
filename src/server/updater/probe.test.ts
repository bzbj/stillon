import { expect, test } from "bun:test"
import path from "node:path"
import { probeEnvironment } from "./probe"

test("the isolated process inherits no real storage, proxy, shell refresh or provider overrides", () => {
  const home = path.resolve("disposable-home")
  const env = probeEnvironment(home, { PATH: "bin", SystemRoot: "windows", HOME: "/real", USERPROFILE: "/real",
    LOCALAPPDATA: "/real/appdata", APPDATA: "/real/roaming", XDG_CONFIG_HOME: "/real/.config",
    OPENAI_API_KEY: "private", CODEX_HOME: "/real/codex", STILLON_REFRESH_PATH: "1",
    STILLON_CONNECT_ORIGIN: "https://private.invalid", HTTPS_PROXY: "http://private.invalid" })
  expect(env).toEqual({ HOME: home, USERPROFILE: home, PATH: "bin", SystemRoot: "windows",
    APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"),
    STILLON_RUNTIME_PROFILE: "prod", STILLON_UPDATE_PROBE: "1" })
})
