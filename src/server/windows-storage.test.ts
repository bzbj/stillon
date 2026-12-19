import { expect, test } from "bun:test"
import { parseStorageRoot, profileHome } from "./windows-storage"

test("Windows location accepts only a generated per-user drive directory", () => {
  const root = "D:\\StillOn-" + "a".repeat(32)
  expect(parseStorageRoot(root)).toBe(root)
  for (const value of ["", "D:\\", "D:\\Users", root + "\\..", root + "\n", root + "\\App", root.slice(1), "\\\\server\\share", "/tmp"]) {
    expect(() => parseStorageRoot(value)).toThrow()
  }
  expect(profileHome("C:\\Users\\example", { STILLON_RUNTIME_PROFILE: "dev" })).toBe("C:\\Users\\example")
})
