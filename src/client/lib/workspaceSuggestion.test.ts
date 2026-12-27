import { expect, test } from "bun:test"
import { workspaceSuggestion as suggest } from "./workspaceSuggestion"

test("only setup and organize are suggested, including after twenty conversations", () => {
  expect(suggest(0, true, 0)).toBe("setup")
  expect(suggest(0, false, 0)).toBeNull()
  expect(suggest(4, true, 0)).toBeNull()
  expect(suggest(5, false, 0)).toBe("organize")
  expect(suggest(20, false, 0)).toBe("organize")
  expect(suggest(20, false, 25)).toBeNull()
  expect(suggest(24, false, 25)).toBeNull()
  expect(suggest(25, false, 25)).toBe("organize")
})
