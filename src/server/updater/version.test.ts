import { expect, test } from "bun:test"
import { desktopTag, newerRelease, releaseTag } from "./version"
import { desktopUpgradeRequested } from "../distribution/desktop-state"
import { parseUpdateArgs } from "./cli"

test("installers order old builds, numbered Betas, the final release and later hotfixes", () => {
  const versions = ["0.9.7", "0.9.7.2", "0.9.8-beta.1", "0.9.8-beta.2", "0.9.8-beta.10", "0.9.8", "0.9.8.1", "0.10.0-beta.1"]
  for (const [i, current] of versions.entries()) {
    expect(desktopTag(current)).toBe("v" + current)
    for (const [j, target] of versions.entries()) {
      expect(newerRelease("v" + target, current)).toBe(j > i)
      if (j < i) expect(() => desktopUpgradeRequested(current, target, true)).toThrow("older")
      else expect(desktopUpgradeRequested(current, target, true)).toBe(j > i)
      if (j > i) expect(() => desktopUpgradeRequested(current, target)).toThrow("confirm")
    }
  }
  expect(newerRelease("0.9.8.0", "0.9.8")).toBe(false)
  expect(newerRelease("0.9.8", "0.9.8.0")).toBe(false)
  expect(() => desktopUpgradeRequested("0.8.10.2", "0.9.8-beta.1", true)).toThrow("Preview 3")
  expect(desktopUpgradeRequested("0.8.10.3", "0.9.8-beta.1", true)).toBe(true)
})

test("only canonical Beta builds can be installed and online requests remain stable-only", () => {
  const beta = "v0.9.8-beta.1"
  expect(desktopTag(beta)).toBe(beta)
  expect(() => releaseTag(beta)).toThrow("stable")
  expect(() => parseUpdateArgs(["request", beta])).toThrow()
  for (const tag of ["0.9.8-beta", "0.9.8-beta.0", "0.9.8-Beta.1", "0.9.8-beta.01", "0.9.8-beta.-1",
    "0.9.8-beta.1.2", "0.9.8.1-beta.2", "0.9.8-beta.1+meta", "0.9.8-beta.1/path", "0.9.8-beta.1\n",
    "0.9.8-beta.9007199254740992", "v0.9.08-beta.1", "0.9.8-rc.1"]) {
    expect(() => desktopTag(tag)).toThrow()
    expect(() => newerRelease(tag, "0.9.7")).toThrow()
  }
})
