import { expect, test } from "bun:test"
import { workspaceSuggestion as suggest } from "./workspaceSuggestion"

test("one suggestion per stage, with an independent organize cooldown", () => {
  expect(suggest(0,true,0,true)).toBe("setup")
  expect(suggest(0,false,0,true)).toBeNull()
  expect(suggest(4,true,0,true)).toBeNull()
  expect(suggest(5,false,0,true)).toBe("organize")
  expect(suggest(19,false,25,true)).toBeNull()
  expect(suggest(20,false,0,true)).toBe("dreaming")
  expect(suggest(24,false,25,false)).toBeNull()
  expect(suggest(25,false,25,false)).toBe("organize")
})
