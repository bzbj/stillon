import { expect, test } from "bun:test"
import { webUICommand } from "./WebUIUpdate"

test("a standalone WebUI check is recognized only on direct, attachment-free submission", () => {
  for (const text of ["拉取代码热更新", "拉取代码，热更新。", "  检查界面更新！  "]) {
    expect(webUICommand(text, false, false)).toBe("zh")
    expect(webUICommand(text, false, true)).toBeUndefined()
    expect(webUICommand(text, true, false)).toBeUndefined()
  }
  expect(webUICommand("/update-ui", false, false)).toBe("en")
  for (const text of ["", "‘拉取代码热更新’", "拉取代码热更新？", "帮我解释拉取代码热更新", "拉取代码热更新\n然后提交",
    "拉取代码热更新 https://example.test", "/update-ui --force", "git pull", "升级软件", "/update"]) {
    expect(webUICommand(text, false, false)).toBeUndefined()
  }
})
