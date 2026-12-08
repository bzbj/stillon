import { expect, test } from "bun:test"
import { isHiddenEntryName, isHiddenTreePath } from "./project-tree"

test("hides dot-prefixed entries and path segments on every platform", () => {
  for (const name of [".agent", ".env", ".DS_Store"]) expect(isHiddenEntryName(name)).toBe(true)
  for (const name of ["env", "agent"]) expect(isHiddenEntryName(name)).toBe(false)
  expect(isHiddenTreePath("a/.cache/b")).toBe(true)
  expect(isHiddenTreePath("a/cache/b")).toBe(false)
})
