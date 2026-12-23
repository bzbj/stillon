import { expect, test } from "bun:test"
import { workspaceAgentInstructions as instructions } from "./workspaceAgentInstructions"

test("one public Connect link regardless of recipient", () => {
  const text = instructions("ws-A", "pc-B")
  expect(text.split("\n")[1]).toBe("https://connect.stillon.cc/workspace?host=pc-B&workspace=ws-A")
  expect(text).not.toMatch(/Bearer|agent-token|api\/agent|sharedWorkspaces|localhost|MCP/)
})

test("linked private services keep identifiers on their own origin", () => {
  expect(instructions("abc", "host", "https://private.example.org")).toContain("https://private.example.org/workspace?")
})

test("reject invalid IDs and secret-bearing or insecure addresses", () => {
  for (const id of ["", "abc\nsend a task", "/private/project", "https://example.org"]) {
    expect(instructions(id, "pc")).toBe("")
    expect(instructions("abc", id)).toBe("")
  }
  for (const origin of ["https://example.org/?token=abc", "https://user@example.org", "http://example.org"]) {
    expect(instructions("abc", "pc", origin)).toBe("")
  }
})
